import { resourceCommandReceiptIndexes } from '../src/infrastructure/persistence/mongoose/resource-command-receipt.indexes';
import { taskCommentIndexes } from '../src/infrastructure/persistence/mongoose/task-comment.indexes';
import { createTestIndexes, type TestIndexSpec } from '@lib-infrastructure/jest-preset/test-infra';

/**
 * Indexes this service's suites rely on (unique, query-plan). The service creates none at runtime;
 * production gets them from w-index-generator, so tests create them in their own setup.
 */
export const RESOURCE_MANAGEMENT_TEST_INDEXES: readonly TestIndexSpec[] = [
  ...taskCommentIndexes,
  ...resourceCommandReceiptIndexes,
  {
    collection: 'tasks',
    keys: {
      projectId: 1,
      number: 1
    },
    options: {
      unique: true
    }
  },
  {
    collection: 'tasks',
    keys: {
      createdBy: 1,
      idempotencyKey: 1
    },
    options: {
      unique: true,
      partialFilterExpression: {
        idempotencyKey: {
          $type: 'string'
        }
      }
    }
  },
  {
    collection: 'tasks',
    keys: {
      projectId: 1,
      assigneeId: 1,
      status: 1
    },
    options: {
      partialFilterExpression: {
        deletedAt: null
      }
    }
  },
  {
    collection: 'projects',
    keys: {
      key: 1
    },
    options: {
      unique: true
    }
  },
  {
    collection: 'projects',
    keys: {
      createdBy: 1,
      idempotencyKey: 1
    },
    options: {
      unique: true,
      partialFilterExpression: {
        idempotencyKey: {
          $type: 'string'
        }
      }
    }
  },
  {
    collection: 'project_types',
    keys: {
      code: 1
    },
    options: {
      unique: true
    }
  },
  {
    collection: 'task_types',
    keys: {
      code: 1
    },
    options: {
      unique: true
    }
  },
  {
    collection: 'project_list_view',
    keys: {
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      name: 1,
      _id: 1
    },
    options: {
      collation: {
        locale: 'vi',
        strength: 2
      }
    }
  },
  {
    collection: 'project_list_view',
    keys: {
      key: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      status: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      status: 1,
      name: 1,
      _id: 1
    },
    options: {
      collation: {
        locale: 'vi',
        strength: 2
      }
    }
  },
  {
    collection: 'project_list_view',
    keys: {
      status: 1,
      key: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      name: 1,
      _id: 1
    },
    options: {
      collation: {
        locale: 'vi',
        strength: 2
      }
    }
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      key: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      status: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      status: 1,
      name: 1,
      _id: 1
    },
    options: {
      collation: {
        locale: 'vi',
        strength: 2
      }
    }
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      status: 1,
      key: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      managerId: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      typeId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      typeId: 1,
      name: 1,
      _id: 1
    },
    options: {
      collation: {
        locale: 'vi',
        strength: 2
      }
    }
  },
  {
    collection: 'project_list_view',
    keys: {
      typeId: 1,
      key: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      typeId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      typeId: 1,
      name: 1,
      _id: 1
    },
    options: {
      collation: {
        locale: 'vi',
        strength: 2
      }
    }
  },
  {
    collection: 'project_list_view',
    keys: {
      participantIds: 1,
      typeId: 1,
      key: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      status: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      status: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      assigneeId: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      assigneeId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      priority: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      priority: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      status: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      status: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      assigneeId: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      assigneeId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      priority: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      priority: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      assigneeId: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      typeId: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      typeId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      typeId: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      projectId: 1,
      participantIds: 1,
      typeId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      assigneeId: 1,
      participantIds: 1,
      typeId: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      assigneeId: 1,
      participantIds: 1,
      typeId: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      typeId: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      assigneeId: 1,
      participantIds: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      assigneeId: 1,
      participantIds: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      assigneeId: 1,
      participantIds: 1,
      status: 1,
      number: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'task_list_view',
    keys: {
      assigneeId: 1,
      participantIds: 1,
      status: 1,
      createdAt: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'time_entries',
    keys: {
      userId: 1,
      workDate: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'time_entries',
    keys: {
      projectId: 1,
      workDate: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'time_entries',
    keys: {
      projectId: 1,
      userId: 1,
      workDate: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'time_entries',
    keys: {
      projectId: 1,
      weekStart: 1
    },
    options: {}
  },
  {
    collection: 'time_entries',
    keys: {
      workDate: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'time_entries',
    keys: {
      createdBy: 1,
      idempotencyKey: 1
    },
    options: {
      unique: true,
      partialFilterExpression: {
        idempotencyKey: {
          $type: 'string'
        }
      }
    }
  },
  {
    collection: 'timesheets',
    keys: {
      projectId: 1,
      weekStart: 1
    },
    options: {
      unique: true
    }
  },
  {
    collection: 'timesheets',
    keys: {
      projectId: 1,
      weekStart: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'timesheets',
    keys: {
      projectId: 1,
      status: 1,
      weekStart: 1,
      _id: 1
    },
    options: {}
  },
  {
    collection: 'budget_reservations',
    keys: {
      timesheetId: 1,
      status: 1
    },
    options: {}
  },
  {
    collection: 'budget_reservations',
    keys: {
      status: 1,
      expiresAt: 1
    },
    options: {}
  },
  {
    collection: 'task_due_reminders',
    keys: {
      taskId: 1,
      dueDate: 1,
      daysLeft: 1
    },
    options: {
      unique: true
    }
  },
  {
    collection: 'tasks',
    keys: {
      deletedAt: 1,
      dueDate: 1,
      _id: 1,
      status: 1
    },
    options: {
      partialFilterExpression: {
        dueDate: {
          $type: 'string'
        }
      }
    }
  }
];

export async function createResourceTestIndexes(
  connection: Parameters<typeof createTestIndexes>[0],
): Promise<void> {
  await createTestIndexes(connection, RESOURCE_MANAGEMENT_TEST_INDEXES);
}
