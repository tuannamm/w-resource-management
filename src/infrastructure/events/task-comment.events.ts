import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsArray, IsString, IsUUID, MaxLength } from 'class-validator';
import type { TaskCommentFact } from '../../application/ports/task-comment.ports';
export class TaskCommentData implements TaskCommentFact {
  @IsUUID('4') taskId!: string;
  @IsUUID('4') projectId!: string;
  @IsString() taskTitle!: string;
  @IsString() projectName!: string;
  @IsUUID('4') commentId!: string;
  @IsUUID('4') authorId!: string;
}
export class TaskCommentAddedData extends TaskCommentData {
  @IsString() @MaxLength(200) excerpt!: string;
  @IsArray() @IsUUID('4', { each: true }) recipientIds!: string[];
}
export class TaskCommentDeletedData extends TaskCommentData {
  @IsUUID('4') deletedBy!: string;
}
const activity = (d: TaskCommentData) => ({
  target: { type: 'task', id: d.taskId, label: d.taskTitle },
  scope: { projectId: d.projectId, label: d.projectName },
});
@IntegrationEvent({
  type: 'task',
  action: 'comment_added',
  version: 1,
  data: TaskCommentAddedData,
  activity,
})
export class TaskCommentAddedEvent extends BaseEvent<TaskCommentAddedData> {}
@IntegrationEvent({
  type: 'task',
  action: 'comment_edited',
  version: 1,
  data: TaskCommentData,
  activity,
})
export class TaskCommentEditedEvent extends BaseEvent<TaskCommentData> {}
@IntegrationEvent({
  type: 'task',
  action: 'comment_deleted',
  version: 1,
  data: TaskCommentDeletedData,
  activity,
})
export class TaskCommentDeletedEvent extends BaseEvent<TaskCommentDeletedData> {}
