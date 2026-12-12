#!/usr/bin/env bash
# Checks the whole flow on the runtime instance, from a learning event to the
# at-risk learner list, through the operator API (docs/adr/0030).
#
# Purpose:    after terraform apply of the runtime layer, show that the API,
#             the worker, the nightly aggregation and the model service work
#             together on AWS.
# Parameters: --as-of-date YYYY-MM-DD  cutoff date of the prediction run
#                                     (required). A seeded course run must
#                                     be on day 7 to 70 on that date.
#             --instance-id ID         runtime instance (default: the
#                                     instance_id output of infra/aws/runtime)
# Needs:      the two port forwarding sessions that the runtime layer's
#             outputs print, open in other terminals (API on localhost:3000,
#             model service on localhost:3001); the AWS CLI signed in; curl
#             and Node.js. Runs the nightly aggregation of the day before the
#             cutoff date on the instance through Systems Manager Run Command.
# Example:    scripts/deployment/check-deployment.sh --as-of-date 2026-12-10
set -euo pipefail

API=http://localhost:3000
MODEL_SERVICE=http://localhost:3001
REGION=ap-southeast-2
repo_root=$(cd "$(dirname "$0")/../.." && pwd)

as_of_date=""
instance_id=""
while [ $# -gt 0 ]; do
  case "$1" in
    --as-of-date) as_of_date=$2; shift 2 ;;
    --instance-id) instance_id=$2; shift 2 ;;
    *) echo "Unknown parameter: $1" >&2; exit 2 ;;
  esac
done
if ! [[ $as_of_date =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  echo "--as-of-date YYYY-MM-DD is required." >&2
  exit 2
fi
if [ -z "$instance_id" ]; then
  instance_id=$(terraform -chdir="$repo_root/infra/aws/runtime" output -raw instance_id)
fi
activity_date=$(date --utc --date "$as_of_date -1 day" +%F)

step() { printf '\n==> %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }

# Prints the value at a dotted path, such as aggregationRuns.0.status, of the JSON on stdin.
json() {
  node -e '
    let text = "";
    process.stdin.on("data", (chunk) => (text += chunk));
    process.stdin.on("end", () => {
      let value = JSON.parse(text);
      for (const key of process.argv[1].split(".")) value = value?.[key];
      process.stdout.write(typeof value === "object" ? JSON.stringify(value) : String(value));
    });' "$1"
}

# Runs a shell command as root in /opt/app on the instance and prints its output.
on_instance() {
  local parameters command_id status
  parameters=$(node -e 'process.stdout.write(JSON.stringify({ commands: ["cd /opt/app && " + process.argv[1]] }))' "$1")
  # MSYS_NO_PATHCONV keeps Git Bash from rewriting the instance paths.
  command_id=$(MSYS_NO_PATHCONV=1 aws ssm send-command --region "$REGION" --instance-ids "$instance_id" \
    --document-name AWS-RunShellScript --parameters "$parameters" \
    --query Command.CommandId --output text | tr -d '\r')
  aws ssm wait command-executed --region "$REGION" --command-id "$command_id" \
    --instance-id "$instance_id" || true
  status=$(aws ssm get-command-invocation --region "$REGION" --command-id "$command_id" \
    --instance-id "$instance_id" --query Status --output text | tr -d '\r')
  if [ "$status" != Success ]; then
    aws ssm get-command-invocation --region "$REGION" --command-id "$command_id" \
      --instance-id "$instance_id" --query StandardErrorContent --output text >&2
    fail "command on the instance ended with $status: $1"
  fi
  aws ssm get-command-invocation --region "$REGION" --command-id "$command_id" \
    --instance-id "$instance_id" --query StandardOutputContent --output text
}

step "Health of the API and the model service"
curl --fail --silent --show-error "$API/health/ready" >/dev/null
curl --fail --silent --show-error "$MODEL_SERVICE/health/ready" >/dev/null
echo ok

step "Loaded model"
model_version=$(curl --fail --silent --show-error "$MODEL_SERVICE/operator/model" | json modelVersion)
echo "modelVersion $model_version"

step "A course run on day 7 to 70 on $as_of_date, with one of its learners and materials"
ids=$(on_instance "docker compose exec -T postgres psql -U app -d learning_early_warning -At -F ' ' -c \"
  select r.id, e.learner_id, m.id
  from course_run r
  join enrollment e on e.course_run_id = r.id and e.unregistered_at is null
  join material m on m.course_run_id = r.id
  where date '$as_of_date' - r.start_date between 7 and 70
  order by r.start_date desc, e.learner_id, m.id
  limit 1\"")
read -r course_run_id learner_id material_id <<<"$ids"
[ -n "${material_id:-}" ] || fail "no seeded course run is on day 7 to 70 on $as_of_date"
echo "course run $course_run_id"

step "Three learning events on $activity_date"
events=$(node -e '
  const [learnerId, materialId, day] = process.argv.slice(1);
  const events = ["09:00", "09:05", "21:30"].map((time) => ({
    eventId: crypto.randomUUID(),
    eventType: "material_viewed",
    learnerId,
    materialId,
    occurredAt: `${day}T${time}:00Z`,
    schemaVersion: 1,
  }));
  process.stdout.write(JSON.stringify({ events }));' "$learner_id" "$material_id" "$activity_date")
accepted=$(curl --fail --silent --show-error --header 'Content-Type: application/json' \
  --data "$events" "$API/learning-events" | json accepted)
[ "$accepted" = 3 ] || fail "accepted $accepted events, expected 3"
echo "accepted 3"

step "The worker empties the queue"
for _ in $(seq 1 30); do
  queue=$(curl --fail --silent --show-error "$API/operator/ingestion" | json queue)
  if [ "$(json waiting <<<"$queue")$(json active <<<"$queue")$(json delayed <<<"$queue")" = 000 ]; then
    break
  fi
  sleep 1
done
echo "queue $queue"
[ "$(json waiting <<<"$queue")$(json active <<<"$queue")$(json delayed <<<"$queue")" = 000 ] || fail "the queue is not empty"
[ "$(json failed <<<"$queue")" = 0 ] || fail "the queue has failed jobs"

step "Nightly aggregation of $activity_date"
on_instance "docker compose exec -T worker node dist/cli/aggregate.js --date $activity_date" >/dev/null
latest=$(curl --fail --silent --show-error "$API/operator/ingestion" | json aggregationRuns.0)
echo "$latest"
[ "$(json activityDate <<<"$latest")" = "$activity_date" ] || fail "the latest aggregation run is not of $activity_date"
[ "$(json status <<<"$latest")" = succeeded ] || fail "the aggregation of $activity_date did not succeed"

step "Prediction run of $as_of_date"
curl --fail --silent --show-error --header 'Content-Type: application/json' \
  --data "{\"courseRunId\":\"$course_run_id\",\"asOfDate\":\"$as_of_date\"}" \
  "$MODEL_SERVICE/prediction-runs"
echo
run=$(curl --fail --silent --show-error "$API/operator/prediction-runs?limit=1" | json predictionRuns.0)
[ "$(json courseRunId <<<"$run")" = "$course_run_id" ] || fail "the latest prediction run is of another course run"
[ "$(json modelVersion <<<"$run")" = "$model_version" ] || fail "the latest prediction run used another model version"

step "At-risk learner list"
list=$(curl --fail --silent --show-error "$API/course-runs/$course_run_id/at-risk-learners?limit=3")
[ "$(json asOfDate <<<"$list")" = "$as_of_date" ] || fail "the list is not of $as_of_date"
[ "$(json modelVersion <<<"$list")" = "$model_version" ] || fail "the list is not of model $model_version"
echo "$list"

printf '\nDeployment check passed.\n'
