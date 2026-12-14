# AWS 배포

[English](README.md) | 한국어

docker compose 스택을 자기 AWS 계정에 직접 배포하려는 엔지니어는 이 문서를 보면 됩니다. 빈 계정에서
세 층을 만들고, 배포를 확인하고, 실행 층을 지우기까지의 명령을 실행 순서대로 적습니다.

## 층 구성

`infra/aws/`의 Terraform 코드는 스택을 시드니 리전(`ap-southeast-2`)에 세 층으로 배포하며, 층마다
상태를 따로 둡니다. 요금은 2026-12-07(ECR은 12-08)에 AWS Price List API로 조회한 온디맨드
가격입니다.

아래 구성도는 세 층의 리소스와, 이미지, 모델 파일, Terraform 상태, 접속이 들어오는 경로를 보여 줍니다.
점선 상자인 실행 층은 쓰는 동안에만 있습니다.

```mermaid
flowchart LR
  ci["GitHub Actions CI"]
  subgraph pc["PC"]
    tf["Terraform"]
    push["docker push<br/>local- tag"]
    ssm["Session Manager<br/>port forwarding"]
  end
  subgraph foundation["Foundation layer: kept"]
    state[("S3 bucket<br/>Terraform state")]
    ecr[("ECR repository<br/>API image")]
    budget["Monthly budget<br/>email alerts"]
  end
  subgraph data["Data layer: kept"]
    volume[("Data volume, EBS<br/>PostgreSQL, MongoDB,<br/>passwords, model files")]
  end
  subgraph runtime["Runtime layer: only while in use"]
    ec2["EC2 instance<br/>compose stack"]
    root[("EC2 root volume<br/>Redis queue")]
  end
  ci -->|API image on main| ecr
  push -->|API image| ecr
  ecr ~~~ volume
  volume <-->|mounted, model file written| ec2
  ecr -->|pulls the image| ec2
  tf -->|state of each layer| state
  tf -->|model file in user data| ec2
  ssm -->|3000 to the API,<br/>3001 to the model service| ec2
  volume ~~~ root
  style runtime stroke-dasharray: 5 5
```

| 층 | 폴더 | 만드는 때 | 담는 것 | 요금 |
| --- | --- | --- | --- | --- |
| 기반 층 | `foundation` | 한 번 만들고 계속 둠 | 모든 층의 Terraform 상태를 담는 S3 버킷, API 이미지를 담는 ECR 저장소, CI가 API 이미지를 ECR에 올릴 때 쓰는 IAM 역할, 이메일로 알리는 월 비용 예산([ADR 0008](../../docs/adr/0008-terraform-state-storage.ko.md), [ADR 0009](../../docs/adr/0009-ci-image-publishing.ko.md)) | 버킷과 ECR 저장소에 담은 데이터의 양만큼. ECR은 GB당 월 0.10 USD |
| 데이터 층 | `data` | 한 번 만들고 계속 둠 | 데이터 볼륨: 암호화한 10 GB EBS 볼륨 하나. 실행 층이 없는 동안 PostgreSQL과 MongoDB의 데이터, 데이터베이스 비밀번호 파일, 모델 파일을 보관([ADR 0028](../../docs/adr/0028-data-volume.ko.md)) | GB당 월 0.096 USD, 10 GB에 월 0.96 USD |
| 실행 층 | `runtime` | 서비스를 시험하거나 시연할 때 만들고, 끝나면 지움 | compose 스택을 실행하는 EC2 인스턴스 한 대, 데이터 볼륨 연결, 인바운드 규칙이 없는 보안 그룹, 인스턴스의 IAM 역할([ADR 0010](../../docs/adr/0010-runtime-host-and-access.ko.md)) | 기본 인스턴스 유형 `c7i-flex.large` 시간당 0.11072 USD, 퍼블릭 IPv4 주소 시간당 0.005 USD, 20 GB 루트 볼륨 GB당 월 0.096 USD |

## 준비물

명령에는 Terraform 1.10 이상, AWS CLI와 그 Session Manager 플러그인, Docker, GitHub CLI, curl, 배포
확인 스크립트가 쓰는 Node.js가 필요하며, AWS CLI와 GitHub CLI는 이 리소스를 만들고 저장소 시크릿을
설정할 수 있는 계정으로 각각 로그인해 둡니다. 실행 층은 계정의 기본 VPC를 쓰므로, 기본 VPC를 지운
계정에서는 `aws ec2 create-default-vpc`로 먼저 다시 만듭니다. 실행할 버전의 모델 파일
`data/models/risk/<version>/model.json`도 PC에 있어야 하며, 만드는 명령은 루트 README의
[위험 모델 학습](../../README.ko.md#위험-모델-학습)에 있습니다. 배포마다 다른 값인 예산 알림
이메일과 GitHub 저장소(`terraform.tfvars`), 상태 버킷 이름(`backend.hcl`)은 git이 무시하는 파일에
둡니다. `cd`의 경로는 저장소 루트 기준이고, `cd`가 없는 절은 앞 절의 폴더에서 이어 실행합니다.

## 기반 층

다음 명령은 설정 예시를 복사하고, GitHub 저장소 소유자와 저장소의 숫자 ID를 출력합니다.

```bash
cd infra/aws/foundation
cp terraform.tfvars.example terraform.tfvars        # 설정 예시 복사
gh api repos/<owner>/<name> --jq '.owner.id, .id'   # 소유자 ID와 저장소 ID 출력
```

복사한 `terraform.tfvars`에는 예산 알림 이메일(`budget_alert_email`), `main` 브랜치에서 API 이미지를
게시할 GitHub 저장소 owner/name(`github_repository`), 출력된 두 ID(`github_repository_owner_id`,
`github_repository_id`)를 적습니다. 예산(`monthly_budget_usd`, 기본값 월 10 USD)은 실제 비용이 80%를
넘거나 예상 비용이 100%를 넘으면 이메일을 보냅니다.

상태 버킷은 첫 apply가 만들므로, 다음 명령은 backend를 local로 바꾸는 override 파일을 두고 apply한
뒤 그 파일을 지웁니다. apply는 `state_bucket_name`을 출력하며, 이때부터 기반 층의 요금이 붙습니다.

```bash
printf 'terraform {\n  backend "local" {}\n}\n' >backend_override.tf    # backend를 local로 바꾸는 override 파일 만들기
terraform init
terraform apply
rm backend_override.tf                                                  # override 파일 지우기
```

다음 명령은 상태를 버킷으로 옮깁니다. `cp` 뒤에 `backend.hcl`의 `bucket`에 `state_bucket_name` 값을
적고, 옮긴 뒤 `terraform plan`이 `No changes.`를 출력하는지 봅니다.

```bash
cp backend.hcl.example backend.hcl                          # 설정 예시 복사
terraform init -backend-config=backend.hcl -migrate-state   # 상태를 버킷으로 옮기기
terraform plan                                              # 변경 없음 확인
```

다음 명령으로 CI 역할의 ARN을 GitHub 시크릿에 넣으면, `main`에 푸시할 때마다 검사가 통과한 뒤 CI가
마지막 커밋의 API 이미지를 ECR에 올립니다. 태그는 그 커밋의 SHA 전체입니다. ECR은 최근 이미지 10개를
남기며, 이미지에는 ECR 요금이 붙습니다.

```bash
gh secret set AWS_ECR_PUSH_ROLE_ARN --repo <owner>/<name> --body "$(terraform output -raw ci_ecr_push_role_arn)"
```

## 데이터 층

다음 명령은 데이터 볼륨을 기본값 `ap-southeast-2a`(변수 `availability_zone`)에 만들며, 이때부터
요금이 붙습니다. `cp` 뒤에는 `backend.hcl`의 `bucket`에 기반 층과 같은 버킷 이름을 적습니다.

```bash
cd infra/aws/data
cp backend.hcl.example backend.hcl          # 설정 예시 복사
terraform init -backend-config=backend.hcl
terraform apply                             # 데이터 볼륨 만들기
```

apply는 `volume_id`와 `availability_zone`을 출력하며, 실행 층 인스턴스는 이 가용 영역에 생깁니다.

## 실행 층

ECR에 이미지가 없는 커밋(시크릿을 넣기 전이나 `main`에 없는 커밋)을 배포하려면, 저장소 루트에서 다음
명령으로 그 커밋의 API 이미지를 빌드해 `local-` 태그로 ECR에 올립니다.
`docker push --platform linux/amd64`는 인스턴스의 플랫폼용 이미지 하나만 올리며, 올린 이미지에도 ECR
요금이 붙습니다.

```bash
registry="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.ap-southeast-2.amazonaws.com"
image="$registry/learning-early-warning/api:local-$(git rev-parse --short HEAD)"
aws ecr get-login-password --region ap-southeast-2 | docker login --username AWS --password-stdin "$registry"   # Login Succeeded 출력
docker build --file services/api/Dockerfile --tag "$image" .
docker push --platform linux/amd64 "$image"                                                                     # 마지막 줄에 digest: sha256:… 출력
```

`terraform apply`에는 API 이미지의 태그(CI가 올린 커밋 SHA 전체, 또는 `local-<짧은 SHA>` 태그)와
모델 서비스가 불러올 모델 버전을 주며, apply부터 destroy까지 실행 층의 요금이 붙습니다. plan은
태그가 ECR에 없거나, PC에 모델 파일이 없거나, 파일의 `modelVersion`이 다르거나, 데이터 층이 없으면
멈춥니다([ADR 0029](../../docs/adr/0029-model-file-delivery.ko.md)).

> **주의:** 실행 층이 있는 동안 다른 태그나 모델 버전으로 apply하면 인스턴스를 새로 만들어 큐의 학습
> 이벤트를 잃으므로, 먼저 [지우기와 남는 것](#지우기와-남는-것)의 첫 명령으로 큐가 비었는지
> 확인합니다.

```bash
cd infra/aws/runtime
cp backend.hcl.example backend.hcl                                          # 설정 예시 복사 (bucket은 기반 층과 같은 이름)
terraform init -backend-config=backend.hcl
terraform apply -var image_tag=<tag> -var risk_model_version=<version>      # 실행 층 만들기
```

인스턴스는 첫 시작 때 데이터 볼륨을 마운트하고 compose 스택을 시작합니다. 2026-12-12의 시험(변수
기본값, 새 데이터 볼륨, 캐시된 이미지 없음)에서는 apply를 시작하고 약 126초 뒤 모델 서비스까지 헬스
체크를 통과했습니다.

## 접속과 확인

보안 그룹에 인바운드 규칙이 없으므로, Session Manager의 포트 포워딩으로 PC의 3000번과 3001번 포트에
연결합니다. 이 포트를 쓰는 프로세스(로컬 스택은 `docker compose stop api model`)를 먼저 멈추고, 다음
명령이 출력하는 두 명령을 각각 다른 터미널에서 실행해 둡니다.

```bash
terraform output -raw port_forwarding_command                 # PC의 127.0.0.1:3000을 API로 전달하는 명령 출력
terraform output -raw model_service_port_forwarding_command   # PC의 127.0.0.1:3001을 모델 서비스로 전달하는 명령 출력
```

서비스가 뜨기 전에 연 포워딩은 끊길 수 있으며, 그때는 그 명령을 다시 실행합니다.

다음 스크립트는 포트 포워딩을 열어 둔 채 학습 이벤트 세 건을 보내고, 작업자가 저장했는지 본 뒤,
컷오프 날짜 전날의 야간 집계와 컷오프 날짜의 예측을 실행해 주의 학습자 목록이 나오는지 확인합니다.
컷오프 날짜는 개설 시작일(`curl http://127.0.0.1:3000/course-runs`의 `startDate`)부터 7일째에서
70일째 사이로 고르며, 다른 매개변수는 `scripts/deployment/check-deployment.sh` 맨 위의 주석에
있습니다.

```bash
../../../scripts/deployment/check-deployment.sh --as-of-date <YYYY-MM-DD>   # 인스턴스에서 전체 흐름 확인
```

모든 단계가 통과하면 `Deployment check passed.`를 출력합니다. 실패하면 그 단계에서 `FAILED:`로
시작하는 줄이나 실패한 명령의 오류를 출력하고 멈추며, 인스턴스를 볼 때는 출력
`shell_session_command`로 셸을 열고 명령을 한 줄씩 입력합니다.

## 지우기와 남는 것

> **주의:** 학습 이벤트 큐는 인스턴스의 루트 볼륨에 있어 `terraform destroy`가 인스턴스와 함께
> 지우므로, 큐의 작업 수 네 개 가운데 하나라도 0이 아니면 저장되지 않은 학습 이벤트를 잃으며 되살릴
> 수 없습니다.

다음 명령은 큐가 비었는지 확인하고, 실행 층을 지운 뒤 Terraform 상태에 남은 리소스가 없는지 봅니다.
큐 응답의 필드는 루트 README의 [운영자 API](../../README.ko.md#운영자-api)에 있습니다.

```bash
curl http://127.0.0.1:3000/operator/ingestion                               # 큐가 비었는지 확인
terraform destroy -var image_tag=<tag> -var risk_model_version=<version>    # 실행 층 지우기
terraform state list                                                        # 남은 리소스 출력 (아무것도 없으면 실행 층이 모두 지워진 것)
```

실행 층을 지운 뒤에도 데이터 볼륨(월 0.96 USD)과 기반 층(버킷과 ECR 저장소에 담은 양만큼)은 남아
요금이 계속 붙습니다. 실행 층을 다시 apply하면 데이터베이스와 비밀번호, 모델 파일이 그대로
돌아옵니다.

> **주의:** 데이터 층을 지우면 데이터베이스, 비밀번호 파일, 모델 파일을 잃습니다. 스냅샷은 없으며,
> 새 데이터 볼륨으로 실행 층을 apply하면 시드 명령의 합성 데이터와 PC의 모델 파일로 다시 시작합니다.
> 기반 층을 지우면 모든 층의 Terraform 상태와 ECR 이미지를 잃으므로, 기반 층은 다른 두 층을 지운
> 뒤에 지웁니다. 이미지는 필요한 커밋을 다시 빌드해 올립니다.

데이터 층과 기반 층을 지우는 절차는 시험하지 않아 이 문서에 없으며, 적어도 그 층의 코드에서
`prevent_destroy`를 먼저 지워야
합니다([ADR 0008](../../docs/adr/0008-terraform-state-storage.ko.md)). 기반 층을 지울 때는 시크릿
`AWS_ECR_PUSH_ROLE_ARN`도 지웁니다.
