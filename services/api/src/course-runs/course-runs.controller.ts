import { Controller, Get, Inject } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DATABASE, type Database } from '../database/database.module.js';
import { course, courseRun } from '../database/schema.js';

export interface CourseRunView {
  id: string;
  courseCode: string;
  code: string;
  startDate: string;
  lengthDays: number;
}

/** Course runs that learners can enroll in. */
@Controller('course-runs')
export class CourseRunsController {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  @Get()
  async list(): Promise<CourseRunView[]> {
    return this.database
      .select({
        id: courseRun.id,
        courseCode: course.code,
        code: courseRun.code,
        startDate: courseRun.startDate,
        lengthDays: courseRun.lengthDays,
      })
      .from(courseRun)
      .innerJoin(course, eq(course.id, courseRun.courseId))
      .orderBy(asc(course.code), asc(courseRun.code));
  }
}
