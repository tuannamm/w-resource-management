// Production indexes are reconciled through index_configs; this inventory also drives test setup.
export const resourceCommandReceiptIndexes = [
  {
    collection: 'resource_command_receipts',
    keys: { createdAt: 1 },
    options: { name: 'resource_command_receipts_created_at' },
  },
] as const;
