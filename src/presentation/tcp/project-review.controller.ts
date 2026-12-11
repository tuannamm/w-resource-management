import { TypeEmbedInterceptor } from './type-embed.interceptor';
import { UseInterceptors, Controller, UseFilters } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CurrentActor,
  IdempotencyKey,
  RequestId,
} from '@lib-infrastructure/gateway-rpc/worker';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import {
  ProjectSubmissionHandler,
  ProjectReviewEntryHandler,
} from '../../application/project-review/project-review.handlers';
import { ProjectSettlementHandler } from '../../application/project-review/project-settlement.handler';
import { ApplicationError } from '../../application/errors/application-error';
import { ResourceErrorFilter } from './filters/resource-error.filter';
import {
  ProjectReadinessInput,
  ProjectReserveBudgetInput,
  ProjectReviewAddInput,
  ProjectReviewDeleteInput,
  ProjectReviewInput,
  ProjectReviewUpdateInput,
  SubmitProjectInput,
} from './dto/project-review.dto';
import { DEFAULT_BUDGET_CHECK_CALLER } from './time-tracking/time-tracking.controller';

@Controller()
@UseFilters(ResourceErrorFilter)
@UseInterceptors(TypeEmbedInterceptor)
export class ProjectReviewController {
  constructor(
    private readonly submissions: ProjectSubmissionHandler,
    private readonly entries: ProjectReviewEntryHandler,
    private readonly settlement: ProjectSettlementHandler,
    private readonly config: ConfigService,
  ) {}
  @MessagePattern('resource.projects.submit')
  submit(
    @Payload() input: SubmitProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.submissions.submit(actor, input.projectId);
  }
  @MessagePattern('resource.projects.submitReadiness')
  readiness(
    @Payload() input: ProjectReadinessInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.submissions.readiness(actor, input.projectId);
  }
  @MessagePattern('resource.projects.review')
  review(
    @Payload() input: ProjectReviewInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, userId, taskId, weekStart, includeDeleted, ...page } =
      input;
    return this.submissions.reviewEntries(actor, projectId, page, {
      userId,
      taskId,
      weekStart,
      includeDeleted,
    });
  }
  @MessagePattern('resource.projects.review.entries.add')
  add(
    @Payload() input: ProjectReviewAddInput,
    @CurrentActor() actor: GatewayActor,
    @IdempotencyKey() key?: string,
  ) {
    const { projectId, reviewRound, version, ...entry } = input;
    return this.entries.add(actor, projectId, reviewRound, version, entry, key);
  }
  @MessagePattern('resource.projects.review.entries.update')
  update(
    @Payload() input: ProjectReviewUpdateInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, reviewRound, entryId, version, ...patch } = input;
    return this.entries.change(
      actor,
      projectId,
      reviewRound,
      entryId,
      version,
      patch,
    );
  }
  @MessagePattern('resource.projects.review.entries.delete')
  delete(
    @Payload() input: ProjectReviewDeleteInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.entries.change(
      actor,
      input.projectId,
      input.reviewRound,
      input.entryId,
      input.version,
      null,
    );
  }
  @MessagePattern('resource.projects.reserveBudget')
  reserve(
    @Payload() input: ProjectReserveBudgetInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    const caller =
      this.config.get<string>('BUDGET_CHECK_CALLER_SUB')?.trim() ||
      DEFAULT_BUDGET_CHECK_CALLER;
    if (actor.userId !== caller)
      throw new ApplicationError('FORBIDDEN', 'Caller is not allowed');
    if (!requestId?.trim() || requestId.length > 200)
      throw new ApplicationError('VALIDATION_ERROR', 'requestId is required');
    return this.settlement.reserve(requestId, input.subject.id);
  }
}
