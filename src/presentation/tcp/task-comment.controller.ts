import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import { CurrentActor } from '@lib-infrastructure/gateway-rpc/worker';
import { TaskCommentHandler } from '../../application/comments/task-comment.handler';
import {
  AddTaskCommentInput,
  DeleteTaskCommentInput,
  EditTaskCommentInput,
  ListTaskCommentsInput,
} from './dto/task-comment.dto';
import { ResourceErrorFilter } from './filters/resource-error.filter';
@Controller()
@UseFilters(ResourceErrorFilter)
export class TaskCommentController {
  constructor(private readonly comments: TaskCommentHandler) {}
  @MessagePattern('resource.tasks.comments.list')
  list(
    @Payload() dto: ListTaskCommentsInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.comments.list(actor, dto.taskId, dto.cursor, dto.limit);
  }
  @MessagePattern('resource.tasks.comments.add')
  add(
    @Payload() dto: AddTaskCommentInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.comments.add(actor, dto.taskId, dto.body);
  }
  @MessagePattern('resource.tasks.comments.edit')
  edit(
    @Payload() dto: EditTaskCommentInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.comments.change(
      actor,
      dto.taskId,
      dto.commentId,
      dto.version,
      dto.body,
    );
  }
  @MessagePattern('resource.tasks.comments.delete')
  delete(
    @Payload() dto: DeleteTaskCommentInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.comments.change(actor, dto.taskId, dto.commentId, dto.version);
  }
}
