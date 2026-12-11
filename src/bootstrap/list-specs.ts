import { defineListSpec } from '@lib-infrastructure/pagination';

export const PROJECT_NAME_COLLATION = {
  locale: 'vi',
  strength: 2,
} as const;

export const projectListSpec = defineListSpec({
  name: 'projects',
  sortable: {
    createdAt: { field: 'createdAt', type: 'date' },
    name: {
      field: 'name',
      type: 'string',
      maxLength: 100,
      collation: PROJECT_NAME_COLLATION,
    },
    key: { field: 'key', type: 'string', maxLength: 10 },
  },
  defaultSort: { by: 'createdAt', order: 'desc' },
  limit: { default: 10, max: 100 },
  filters: ['participantIds', 'status', 'typeId', 'search'],
  indexedShapes: [
    [],
    ['typeId'],
    ['participantIds', 'typeId'],
    ['status'],
    ['participantIds'],
    ['participantIds', 'status'],
  ],
});

// dueDate is optional/nullable on Task and therefore excluded per D8.
export const taskListSpec = defineListSpec({
  name: 'tasks',
  sortable: {
    number: { field: 'number', type: 'number' },
    createdAt: { field: 'createdAt', type: 'date' },
  },
  defaultSort: { by: 'number', order: 'desc' },
  limit: { default: 10, max: 100 },
  filters: [
    'projectId',
    'participantIds',
    'status',
    'assigneeId',
    'priority',
    'typeId',
    'search',
  ],
  indexedShapes: [
    ['projectId', 'typeId'],
    ['projectId', 'participantIds', 'typeId'],
    ['assigneeId', 'participantIds', 'typeId'],
    ['projectId'],
    ['projectId', 'status'],
    ['projectId', 'assigneeId'],
    ['projectId', 'priority'],
    ['projectId', 'participantIds'],
    ['projectId', 'participantIds', 'status'],
    ['projectId', 'participantIds', 'assigneeId'],
    ['projectId', 'participantIds', 'priority'],
    ['assigneeId', 'participantIds'],
    ['assigneeId', 'participantIds', 'status'],
  ],
});

// submittedAt is optional/undefined on draft and reopened timesheets and excluded per D8.
// Timesheets belong to one project, so every shape is scoped by projectId.
export const timesheetListSpec = defineListSpec({
  name: 'timesheets',
  sortable: {
    weekStart: { field: 'weekStart', type: 'string', maxLength: 10 },
  },
  defaultSort: { by: 'weekStart', order: 'desc' },
  limit: { default: 10, max: 100 },
  filters: ['projectId', 'status', 'weekStart'],
  indexedShapes: [
    ['projectId'],
    ['projectId', 'status'],
    ['projectId', 'status', 'weekStart'],
  ],
});

export const timeEntryListSpec = defineListSpec({
  name: 'time-entries',
  sortable: {
    workDate: { field: 'workDate', type: 'string', maxLength: 10 },
  },
  defaultSort: { by: 'workDate', order: 'desc' },
  limit: { default: 20, max: 100 },
  filters: ['userId', 'projectId', 'workDate'],
  indexedShapes: [
    ['userId', 'workDate'],
    ['projectId', 'workDate'],
    ['projectId', 'userId', 'workDate'],
  ],
});
