import 'reflect-metadata';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { PicController } from '../pic/pic.controller';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';

/**
 * Tahap 4 of docs/DEPARTMENT-SCOPING-PLAN.md: an account limited to departments reads the
 * knowledge of its departments plus GENERAL, changes only its own departments' documents, and
 * sees only its own categories in the PIC directory.
 */

const person = (departments: string[], role: AuthPrincipal['role'] = 'KNOWLEDGE_EDITOR') => ({
  user: { sub: 'u', email: 'u@x.test', name: 'U', role, departments } as unknown as AuthPrincipal,
});
const SALES = person(['SALES']);
const UNLIMITED = person([]);

/** A KnowledgeService over a fake database where each id has the department in `documents`. */
function service(documents: Record<string, string | null>) {
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.startsWith('SELECT department FROM knowledge_documents')) {
      const id = String(values[0]);
      return { rows: id in documents ? [{ department: documents[id] }] : [] };
    }
    return { rows: [] };
  });
  return { knowledge: new KnowledgeService({ query } as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never), query };
}

describe('knowledge list', () => {
  it('gives an account limited to departments its departments plus GENERAL', async () => {
    const { knowledge, query } = service({});
    await knowledge.list({ all: false, categories: ['SALES', 'HR'] });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('d.department = ANY($1::text[])');
    expect(params).toEqual([['SALES', 'HR', 'GENERAL']]);
  });

  it('is unchanged for a caller without a limit', async () => {
    const { knowledge, query } = service({});
    await knowledge.list({ all: true });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[] | undefined];
    expect(sql).not.toContain('WHERE');
    expect(params).toBeUndefined();
  });
});

describe('reading one document', () => {
  const documents = { sales: 'SALES', general: 'GENERAL', hr: 'HR', unlabelled: null };

  it.each(['sales', 'general'])('lets a Sales account read the %s document', async (id) => {
    const { knowledge } = service(documents);
    await expect(knowledge.assertReadable(id, { all: false, categories: ['SALES'] })).resolves.toBeUndefined();
  });

  it.each(['hr', 'unlabelled', 'missing'])('answers 404 for the %s document, as if it did not exist', async (id) => {
    const { knowledge } = service(documents);
    await expect(knowledge.assertReadable(id, { all: false, categories: ['SALES'] })).rejects.toThrow(
      new NotFoundException(`Knowledge document ${id} not found`),
    );
  });

  it('does not even look for a caller without a limit', async () => {
    const { knowledge, query } = service(documents);
    await knowledge.assertReadable('hr', { all: true });
    expect(query).not.toHaveBeenCalled();
  });

  it('checks chunks and the download link before reading them', async () => {
    const knowledge = { assertReadable: vi.fn().mockRejectedValue(new NotFoundException()), chunks: vi.fn(), signedUrl: vi.fn() };
    const controller = new KnowledgeController(knowledge as never);
    await expect(controller.chunks('hr', SALES)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.signedUrl('hr', SALES)).rejects.toBeInstanceOf(NotFoundException);
    expect(knowledge.chunks).not.toHaveBeenCalled();
    expect(knowledge.signedUrl).not.toHaveBeenCalled();
  });
});

describe('changing a document', () => {
  const documents = { sales: 'SALES', general: 'GENERAL', hr: 'HR', unlabelled: null };
  const controller = () => {
    const { knowledge } = service(documents);
    const spies = {
      upload: vi.spyOn(knowledge, 'upload').mockResolvedValue({} as never),
      process: vi.spyOn(knowledge, 'process').mockResolvedValue({} as never),
      retry: vi.spyOn(knowledge, 'retry').mockResolvedValue({} as never),
      updateLabels: vi.spyOn(knowledge, 'updateLabels').mockResolvedValue({} as never),
      reindex: vi.spyOn(knowledge, 'reindex').mockResolvedValue({} as never),
    };
    return { target: new KnowledgeController(knowledge), ...spies };
  };
  const file = { originalname: 'a.pdf' } as Express.Multer.File;

  it('lets a Sales account change a SALES document', async () => {
    const { target, retry, reindex, updateLabels } = controller();
    await target.retry('sales', SALES);
    await target.reindex('sales', SALES);
    await target.updateLabels('sales', { title: 'Katalog' }, SALES);
    expect(retry).toHaveBeenCalledWith('sales');
    expect(reindex).toHaveBeenCalledWith('sales');
    expect(updateLabels).toHaveBeenCalledWith('sales', { title: 'Katalog' });
  });

  it.each([
    ['GENERAL', 'general', ForbiddenException],
    ['unlabelled', 'unlabelled', NotFoundException],
    ['HR', 'hr', NotFoundException],
  ])('refuses a Sales account the %s document', async (_name, id, refusal) => {
    const { target, retry, reindex, updateLabels, process } = controller();
    await expect(target.retry(id, SALES)).rejects.toBeInstanceOf(refusal);
    await expect(target.reindex(id, SALES)).rejects.toBeInstanceOf(refusal);
    await expect(target.process(id, SALES)).rejects.toBeInstanceOf(refusal);
    await expect(target.updateLabels(id, { title: 'x' }, SALES)).rejects.toBeInstanceOf(refusal);
    for (const spy of [retry, reindex, updateLabels, process]) expect(spy).not.toHaveBeenCalled();
  });

  it.each([['HR'], ['GENERAL'], [null]])('will not let a Sales account move its document to %s', async (department) => {
    const { target, updateLabels } = controller();
    await expect(target.updateLabels('sales', { department: department as never }, SALES)).rejects.toBeInstanceOf(ForbiddenException);
    expect(updateLabels).not.toHaveBeenCalled();
  });

  it('lets a Sales account upload a SALES document and nothing else', async () => {
    const { target, upload } = controller();
    await target.upload(file, { department: 'SALES' }, SALES);
    expect(upload).toHaveBeenCalledTimes(1);
    for (const department of ['HR', 'GENERAL', '']) {
      expect(() => target.upload(file, { department }, SALES)).toThrow(ForbiddenException);
    }
    expect(() => target.upload(file, {}, SALES)).toThrow(ForbiddenException);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('leaves an account without a limit, and the worker, free to change anything', async () => {
    const { target, upload, process, updateLabels } = controller();
    await target.upload(file, {}, UNLIMITED);
    await target.updateLabels('hr', { department: 'GENERAL' }, UNLIMITED);
    await target.process('unlabelled', {});
    expect(upload).toHaveBeenCalled();
    expect(updateLabels).toHaveBeenCalled();
    expect(process).toHaveBeenCalledWith('unlabelled');
  });
});

describe('PIC directory', () => {
  const registry = {
    list: vi.fn().mockResolvedValue([{ id: '1', category: 'SALES' }, { id: '2', category: 'HR' }, { id: '3', category: 'OTHERS' }]),
    resolveAll: vi.fn().mockResolvedValue({ SALES: [{ id: '1' }], HR: [{ id: '2' }], OTHERS: [{ id: '3' }] }),
    listRoutingKeys: vi.fn().mockResolvedValue([{ routing_key: 'SALES_DOORS', category: 'SALES' }, { routing_key: 'HR', category: 'HR' }]),
    listDestinations: vi.fn().mockResolvedValue([{ routing_key: 'SALES', category: 'SALES' }, { routing_key: 'OTHERS', category: 'OTHERS' }]),
  };

  it('shows an account limited to departments only its categories', async () => {
    const result = await new PicController(registry as never).list(person(['SALES'], 'VIEWER'));
    expect(result.data.map((row) => row.id)).toEqual(['1']);
    expect(Object.keys(result.routing)).toEqual(['SALES']);
    expect(result.routing_keys.map((entry) => entry.routing_key)).toEqual(['SALES_DOORS']);
    expect(result.destinations.map((entry) => entry.routing_key)).toEqual(['SALES']);
  });

  it('shows everything to an account without a limit', async () => {
    const result = await new PicController(registry as never).list(person([], 'VIEWER'));
    expect(result.data).toHaveLength(3);
    expect(Object.keys(result.routing)).toEqual(['SALES', 'HR', 'OTHERS']);
    expect(result.routing_keys).toHaveLength(2);
    expect(result.destinations).toHaveLength(2);
  });
});
