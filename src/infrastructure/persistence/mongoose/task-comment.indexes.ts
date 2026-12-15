// Production indexes are reconciled through index_configs; this inventory also drives test setup.
export const taskCommentIndexes = [
  {
    collection: 'task_comments',
    name: 'task_comments_oldest',
    keys: { taskId: 1, createdAt: 1, _id: 1 },
    options: {},
  },
  {
    collection: 'task_comments',
    name: 'task_comments_authors',
    keys: { taskId: 1, authorId: 1 },
    options: {},
  },
] as const;
