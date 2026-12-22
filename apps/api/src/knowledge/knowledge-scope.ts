import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DataScope } from '../auth/departments';
import type { DatabaseService } from '../database/database.service';

/**
 * Department scope for knowledge documents (docs/DEPARTMENT-SCOPING-PLAN.md, Tahap 4).
 *
 * A document's department is its `department` label. An account limited to departments reads
 * the documents of those departments plus GENERAL, which every desk shares. It writes only the
 * documents of its own departments: a GENERAL document, or one with no department yet, changes
 * what every desk's customers are told, so it is for accounts without a limit.
 *
 * Only the dashboard is limited. Retrieval and the classifier still read every document: the bot
 * answers every customer, whichever desk they end up at.
 */
export const SHARED_KNOWLEDGE_DEPARTMENT = 'GENERAL';

/** The `$n::text[]` value for the list: null for everything, else the departments readable. */
export function readableDepartments(scope: DataScope): string[] | null {
  return scope.all ? null : [...scope.categories, SHARED_KNOWLEDGE_DEPARTMENT];
}

function canRead(department: string | null, scope: DataScope): boolean {
  return scope.all || (department !== null && (readableDepartments(scope) as string[]).includes(department));
}

function canWrite(department: string | null, scope: DataScope): boolean {
  return scope.all || (department !== null && (scope.categories as readonly string[]).includes(department));
}

const notFound = (id: string) => new NotFoundException(`Knowledge document ${id} not found`);

/**
 * Throws 404 unless the caller may read this document, with the same message as a document that
 * does not exist, so another department is not told that it is there.
 */
export async function assertDocumentReadable(
  database: Pick<DatabaseService, 'query'>,
  documentId: string,
  scope: DataScope,
): Promise<void> {
  if (scope.all) return;
  const department = await departmentOf(database, documentId);
  if (department === undefined || !canRead(department, scope)) throw notFound(documentId);
}

/**
 * Throws unless the caller may change this document: 404 when they cannot even read it, 403 when
 * they can read it but it is not theirs to change (GENERAL).
 */
export async function assertDocumentWritable(
  database: Pick<DatabaseService, 'query'>,
  documentId: string,
  scope: DataScope,
): Promise<void> {
  if (scope.all) return;
  const department = await departmentOf(database, documentId);
  if (department === undefined || !canRead(department, scope)) throw notFound(documentId);
  if (!canWrite(department, scope)) throw sharedRefusal(department);
}

/**
 * Throws 403 unless the caller may give a document this department: on upload, and when a label
 * change moves a document. Moving one of your documents to another department, to GENERAL or to
 * no department would hand it to people you do not answer for.
 */
export function assertDepartmentWritable(department: string | null | undefined, scope: DataScope): void {
  if (scope.all) return;
  const value = department || null;
  if (canWrite(value, scope)) return;
  if (value === null || value === SHARED_KNOWLEDGE_DEPARTMENT) throw sharedRefusal(value);
  throw new ForbiddenException(`Akun ini hanya boleh mengelola dokumen department ${scope.categories.join(', ')}`);
}

function sharedRefusal(department: string | null): ForbiddenException {
  return new ForbiddenException(
    department === null
      ? 'Pilih department dokumen: dokumen tanpa department hanya untuk akun tanpa batas department'
      : 'Dokumen GENERAL dipakai semua department, jadi hanya akun tanpa batas department yang boleh mengubahnya',
  );
}

/** The document's department, null when it has none, undefined when there is no such document. */
async function departmentOf(database: Pick<DatabaseService, 'query'>, documentId: string): Promise<string | null | undefined> {
  const result = await database.query<{ department: string | null }>(
    'SELECT department FROM knowledge_documents WHERE id::text = $1', [documentId],
  );
  return result.rows[0] ? result.rows[0].department : undefined;
}
