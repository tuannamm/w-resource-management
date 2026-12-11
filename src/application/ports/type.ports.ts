import type { CatalogType } from '../../domain/type/type';

export interface TypeRepository {
  find(id: string): Promise<CatalogType | null>;
  list(): Promise<CatalogType[]>;
  create(type: CatalogType): Promise<void>;
  save(type: CatalogType, expectedVersion: number): Promise<boolean>;
  /**
   * Writes the active type inside the caller's transaction, so a concurrent
   * deactivation conflicts instead of leaving a new reference behind.
   */
  lockActive(id: string): Promise<boolean>;
}

export type TypeUsage = Pick<TypeRepository, 'find' | 'lockActive'>;

/** Test default when no catalog is wired. */
export const anyTypeUsable: TypeUsage = {
  find: async () => null,
  lockActive: async () => true,
};
