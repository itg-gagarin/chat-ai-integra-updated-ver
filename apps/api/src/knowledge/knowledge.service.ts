import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import type { Document } from '@langchain/core/documents';
import { QUEUES } from '@integra/shared';
import { DatabaseService } from '../database/database.service';
import { DocumentLoaderService } from '../rag/document-loader.service';
import { DocumentSplitterService } from '../rag/document-splitter.service';
import { EmbeddingService } from '../rag/embedding.service';
import { VectorStoreService } from '../rag/vector-store.service';
import type { DataScope } from '../auth/departments';
import { MinioStorageService } from './minio-storage.service';
import { assertDocumentReadable, assertDocumentWritable, readableDepartments } from './knowledge-scope';

/**
 * Archiving writes this to both `status` and `processing_status`. Two columns for one state looks
 * redundant until you look at the dashboard: it badges `processing_status`, and leaving that at
 * READY on a document whose chunks have just been deleted would be a straightforward lie.
 */
const ARCHIVED = 'ARCHIVED';
const ARCHIVED_REFUSAL = 'Dokumen ini diarsipkan. Pulihkan dulu sebelum diproses ulang.';

/**
 * Why something failed, in a form that is never empty.
 *
 * `error.message` looks like the obvious choice until an `AggregateError` arrives — Node throws one
 * for a connection that failed over several addresses, and its own message is the empty string. A
 * log line built from it read "…its file remains at ai-rag/…pdf:" and then stopped, which told the
 * person reading it exactly nothing about the reason.
 */
/**
 * Why a document yielded no text, said in terms of what the person can do about it.
 *
 * A PDF with no text layer has two quite different causes, and lumping them together sends people
 * to the wrong remedy. A scan is pages of pictures. The other case looks identical to every text
 * extractor and is far more common in practice: a virtual printer such as Windows' "Microsoft
 * Print To PDF" re-drew every letter as vector outlines, so the page has no images *and* no fonts
 * — just filled Bézier curves in the shape of words. That one is not a scanning problem at all;
 * the source document was fine and the export ruined it, so the fix is to export again properly.
 *
 * Naming the producer is what lets the operator tell the two apart without opening anything.
 */
function noTextExtracted(mimeType: string, filename: string, producer?: string): string {
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(filename)) {
    const printer = producer && /print to pdf|xps|image writer|cutepdf|pdfcreator/i.test(producer);
    return `Tidak ada teks yang bisa diambil dari PDF ini${producer ? ` (dibuat oleh "${producer}")` : ''}. `
      + (printer
        ? 'Berkasnya dicetak lewat driver "print to PDF", yang mengubah setiap huruf menjadi gambar garis '
          + 'sehingga tidak ada teks yang tersisa untuk dibaca. Ekspor ulang dari dokumen aslinya '
          + 'dengan Simpan/Ekspor sebagai PDF — jangan lewat menu Print.'
        : 'Halamannya tidak punya lapisan teks — biasanya karena hasil scan, atau karena tulisannya '
          + 'sudah diubah menjadi gambar. Unggah versi digitalnya atau OCR dulu berkasnya.')
      + ' Memproses ulang berkas yang sama tidak akan menolong.';
  }
  return `Tidak ada teks yang bisa diambil dari ${filename}. Berkasnya kosong atau isinya bukan teks.`;
}

function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const nested = (error as { errors?: unknown[] }).errors;
  const code = (error as { code?: string }).code;
  if (error.message) return code && !error.message.includes(code) ? `${error.message} (${code})` : error.message;
  if (Array.isArray(nested) && nested.length) return `${code ?? error.name}: ${nested.map(reason).join('; ')}`;
  return code ?? error.name;
}

const MIME_EXTENSIONS: Record<string, string[]> = {
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'text/plain': ['txt'],
  'text/markdown': ['md', 'markdown'],
};

@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);
  constructor(
    private readonly database: DatabaseService,
    private readonly minio: MinioStorageService,
    private readonly loader: DocumentLoaderService,
    private readonly splitter: DocumentSplitterService,
    private readonly embedding: EmbeddingService,
    private readonly vectors: VectorStoreService,
    @InjectQueue(QUEUES.ingestion) private readonly ingestionQueue: Queue,
  ) {}

  /** Every document, or for an account limited to departments its departments plus GENERAL. */
  async list(scope: DataScope) {
    const departments = readableDepartments(scope);
    const result = departments
      ? await this.database.query(`SELECT d.*, c.code AS chatbot_code FROM knowledge_documents d JOIN chatbots c ON c.id=d.chatbot_id WHERE d.department = ANY($1::text[]) ORDER BY d.created_at DESC`, [departments])
      : await this.database.query(`SELECT d.*, c.code AS chatbot_code FROM knowledge_documents d JOIN chatbots c ON c.id=d.chatbot_id ORDER BY d.created_at DESC`);
    return result.rows;
  }

  /** 404 unless the caller may read the document (knowledge-scope.ts). */
  assertReadable(documentId: string, scope: DataScope) { return assertDocumentReadable(this.database, documentId, scope); }

  /** 404 or 403 unless the caller may change the document (knowledge-scope.ts). */
  assertWritable(documentId: string, scope: DataScope) { return assertDocumentWritable(this.database, documentId, scope); }

  async chunks(documentId: string) {
    const result = await this.database.query(`SELECT id, chunk_index, content, metadata, token_count, created_at FROM knowledge_chunks WHERE document_id=$1 ORDER BY chunk_index`, [documentId]);
    return result.rows;
  }

  /**
   * Relabels a document that is already stored.
   *
   * This is the only way a catalogue uploaded before the metadata fields existed can become
   * `PRODUCT_CATALOG` + `SALES` — re-uploading it would be refused as a checksum duplicate, and
   * the bytes have not changed anyway. Only the four labels move; the file, its checksum and its
   * object key are untouched.
   *
   * A label change is not complete until the chunks carry it, because retrieval filters on chunk
   * metadata rather than on the document row. So when a filterable label changes, the document is
   * queued for reindexing and the caller is told that it was.
   */
  async updateLabels(documentId: string, patch: { title?: string; category?: string | null; department?: string | null; language?: string | null }) {
    const current = await this.database.query<{ title: string; category: string | null; department: string | null; language: string | null; processing_status: string; status: string }>(
      'SELECT title, category, department, language, processing_status, status FROM knowledge_documents WHERE id=$1', [documentId],
    );
    const document = current.rows[0];
    if (!document) throw new NotFoundException(`Knowledge document ${documentId} not found`);

    const next = {
      title: patch.title?.trim() || document.title,
      category: patch.category === undefined ? document.category : (patch.category || null),
      department: patch.department === undefined ? document.department : (patch.department || null),
      language: patch.language === undefined ? document.language : (patch.language || null),
    };
    // The title is descriptive only; the other three are what retrieval filters on, so only they
    // make the stored chunks stale.
    const filterableChanged = next.category !== document.category
      || next.department !== document.department
      || next.language !== document.language;

    await this.database.query(
      `UPDATE knowledge_documents SET title=$2, category=$3, department=$4, language=$5, updated_at=now() WHERE id=$1`,
      [documentId, next.title, next.category, next.department, next.language],
    );

    // An archived document keeps its new labels but is not re-embedded: queuing that would hand
    // the worker a job `process` is bound to refuse, which fails three times and tells nobody
    // anything. The labels are waiting for it if it is ever restored.
    if (!filterableChanged || document.status === ARCHIVED) {
      return { document_id: documentId, ...next, reindex_queued: false, processing_status: document.processing_status };
    }
    await this.queueReindex(documentId);
    return { document_id: documentId, ...next, reindex_queued: true, processing_status: 'QUEUED' };
  }

  /**
   * Re-runs extraction and embedding so every chunk picks up the document's current labels.
   *
   * Unlike `retry`, this is legitimate for a READY document — the content did not fail, its
   * metadata simply moved on. `process` deletes and rewrites the chunks, so the stale ones cannot
   * survive.
   */
  async reindex(documentId: string) {
    const result = await this.database.query<{ id: string; status: string }>('SELECT id, status FROM knowledge_documents WHERE id=$1', [documentId]);
    const document = result.rows[0];
    if (!document) throw new NotFoundException(`Knowledge document ${documentId} not found`);
    // Reindexing an archived document would quietly put it back into retrieval, which is the one
    // thing archiving promised it would not do. Restoring it is the deliberate way back.
    if (document.status === ARCHIVED) throw new ConflictException(ARCHIVED_REFUSAL);
    await this.queueReindex(documentId);
    return { document_id: documentId, processing_status: 'QUEUED', reindex_queued: true };
  }

  /**
   * Takes a document out of use without throwing it away.
   *
   * The embeddings go, because that is the only thing that actually stops the document being
   * read: `status` is copied onto chunk metadata but retrieval passes no filter for it, so a flag
   * on its own would leave the document answering customers while the dashboard claimed it was
   * archived. The file, its checksum and its labels stay, so a restore is a reindex rather than a
   * re-upload — and the checksum staying put means nobody can sidestep this by uploading the same
   * bytes again.
   */
  async archive(documentId: string, actor: string | null) {
    const result = await this.database.query<{ status: string; title: string }>(
      'SELECT status, title FROM knowledge_documents WHERE id=$1', [documentId],
    );
    const document = result.rows[0];
    if (!document) throw new NotFoundException(`Knowledge document ${documentId} not found`);
    if (document.status === ARCHIVED) {
      return { document_id: documentId, status: ARCHIVED, chunks_removed: 0, already_archived: true };
    }

    const removed = await this.purgeEmbeddings(documentId);
    // Written after the purge: while this still says ACTIVE the worker is free to re-ingest, and
    // a crash between the two leaves a document that reads as in-use and simply has no chunks —
    // recoverable with one reindex. The reverse order would advertise an archive that never was.
    await this.database.query(
      `UPDATE knowledge_documents SET status=$2, processing_status=$2, archived_at=now(), archived_by=$3, error_message=NULL, updated_at=now() WHERE id=$1`,
      [documentId, ARCHIVED, actor],
    );
    this.logger.log(`Archived document ${documentId} (${document.title}); ${removed} chunks purged by ${actor ?? 'unknown actor'}`);
    return { document_id: documentId, status: ARCHIVED, chunks_removed: removed, already_archived: false };
  }

  /** Puts an archived document back into use by rebuilding what archiving purged. */
  async restore(documentId: string) {
    const result = await this.database.query<{ status: string }>('SELECT status FROM knowledge_documents WHERE id=$1', [documentId]);
    const document = result.rows[0];
    if (!document) throw new NotFoundException(`Knowledge document ${documentId} not found`);
    if (document.status !== ARCHIVED) throw new ConflictException(`Dokumen ini tidak diarsipkan (status: ${document.status})`);

    await this.database.query(
      `UPDATE knowledge_documents SET status='ACTIVE', archived_at=NULL, archived_by=NULL, updated_at=now() WHERE id=$1`,
      [documentId],
    );
    // Queued rather than done here: re-embedding is the same long job as an upload, and it must
    // run after the status is ACTIVE or `process` would refuse its own work.
    await this.queueReindex(documentId);
    return { document_id: documentId, status: 'ACTIVE', processing_status: 'QUEUED', reindex_queued: true };
  }

  /**
   * Deletes a document and everything derived from it. Not reversible.
   *
   * The order is the whole design. Vectors first, because `langchain_vectors` has no foreign key
   * to the document — deleting the row first would orphan the embeddings permanently, and those
   * embeddings are precisely what retrieval reads. So a failure part-way through can leave a file
   * nobody is using, but never an excerpt that still reaches customers with no document behind it.
   *
   * The stored file goes last and is allowed to fail. By that point the document is already
   * unreachable, and refusing the whole request over a MinIO hiccup would leave the caller
   * pressing delete on something that is, for every purpose that matters, already gone. The
   * object key is logged so an orphan can still be swept up by hand.
   */
  async remove(documentId: string, actor: string | null) {
    const result = await this.database.query<{ bucket: string; object_key: string; title: string }>(
      'SELECT bucket, object_key, title FROM knowledge_documents WHERE id=$1', [documentId],
    );
    const document = result.rows[0];
    if (!document) throw new NotFoundException(`Knowledge document ${documentId} not found`);

    const removed = await this.purgeEmbeddings(documentId);
    await this.database.query('DELETE FROM knowledge_documents WHERE id=$1', [documentId]);

    let fileRemoved = true;
    try {
      await this.minio.remove(document.bucket, document.object_key);
    } catch (error) {
      fileRemoved = false;
      this.logger.error(
        `Deleted document ${documentId} but its file remains at ${document.bucket}/${document.object_key}: ${reason(error)}`,
      );
    }
    this.logger.log(`Deleted document ${documentId} (${document.title}); ${removed} chunks purged by ${actor ?? 'unknown actor'}`);
    return { document_id: documentId, chunks_removed: removed, file_removed: fileRemoved };
  }

  /**
   * Drops a document's embeddings from both stores that hold them.
   *
   * There are two, and they are not interchangeable: `knowledge_chunks` is what the dashboard
   * reads, while `langchain_vectors` is what retrieval searches. Clearing only the first leaves a
   * document that looks empty in the UI and still answers customers, which is the failure this
   * whole feature exists to prevent — so the retrieval store goes first and its result is what
   * the caller is told about.
   */
  private async purgeEmbeddings(documentId: string): Promise<number> {
    await this.vectors.deleteByDocument(documentId);
    const deleted = await this.database.query('DELETE FROM knowledge_chunks WHERE document_id=$1', [documentId]);
    return deleted.rowCount ?? 0;
  }

  private async queueReindex(documentId: string) {
    await this.database.query(
      `UPDATE knowledge_documents SET processing_status='QUEUED', error_message=NULL, updated_at=now() WHERE id=$1`,
      [documentId],
    );
    // A unique jobId per request: BullMQ keeps completed and failed jobs for diagnostics, so a
    // stable id would hand back the previous run instead of enqueueing new work.
    await this.ingestionQueue.add('ingest-document', { document_id: documentId }, {
      jobId: `reindex-${documentId}-${Date.now()}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 500,
    });
  }

  async upload(file: Express.Multer.File, input: { chatbot_id?: string; title?: string; category?: string; department?: string; language?: string; uploaded_by?: string }) {
    this.validateFile(file);
    const chatbotCode = input.chatbot_id ?? 'INTEGRA_DEFAULT';
    const chatbot = await this.database.query<{ id: string }>('SELECT id FROM chatbots WHERE code=$1', [chatbotCode]);
    if (!chatbot.rows[0]) throw new NotFoundException(`Chatbot ${chatbotCode} not found`);
    const documentId = randomUUID();
    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const bucket = process.env.MINIO_BUCKET_RAG ?? 'ai-knowledge';
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const objectKey = `chatbots/${chatbotCode}/documents/${documentId}/original/${safeName}`;
    const duplicate = await this.database.query('SELECT id FROM knowledge_documents WHERE chatbot_id=$1 AND checksum=$2', [chatbot.rows[0].id, checksum]);
    if (duplicate.rows[0]) throw new ConflictException(`Duplicate knowledge document: ${String(duplicate.rows[0].id)}`);
    await this.minio.put(bucket, objectKey, file.buffer, file.mimetype);
    await this.database.query(`INSERT INTO knowledge_documents(id, chatbot_id, title, category, department, language, mime_type, original_filename, bucket, object_key, checksum, file_size, uploaded_by, processing_status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'QUEUED')`,
      [documentId, chatbot.rows[0].id, input.title ?? file.originalname, input.category ?? null, input.department ?? null, input.language ?? null,
        file.mimetype, file.originalname, bucket, objectKey, checksum, file.size, input.uploaded_by ?? null]);
    await this.ingestionQueue.add('ingest-document', { document_id: documentId }, { jobId: `ingest-${documentId}`, attempts: 3, backoff: { type: 'exponential', delay: 1000 }, removeOnComplete: 100, removeOnFail: 500 });
    return { id: documentId, processing_status: 'QUEUED', checksum, bucket, object_key: objectKey };
  }

  async process(documentId: string) {
    const result = await this.database.query(`SELECT d.*, c.code AS chatbot_code FROM knowledge_documents d JOIN chatbots c ON c.id=d.chatbot_id WHERE d.id=$1`, [documentId]);
    const document = result.rows[0] as Record<string, unknown> | undefined;
    if (!document) throw new NotFoundException(`Knowledge document ${documentId} not found`);
    // The gate that makes archiving hold. An ingestion job queued a moment before the archive is
    // still in the queue afterwards, and finishing it would write the vectors straight back —
    // silently, because nobody is watching a background job. Refused rather than skipped so the
    // job fails visibly instead of reporting success for work it deliberately did not do.
    if (document.status === ARCHIVED) throw new ConflictException(ARCHIVED_REFUSAL);
    await this.database.query(`UPDATE knowledge_documents SET processing_status='PROCESSING', error_message=NULL, updated_at=now() WHERE id=$1`, [documentId]);
    try {
      const stream = await this.minio.get(String(document.bucket), String(document.object_key));
      const parts: Buffer[] = [];
      for await (const part of stream) parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
      const loaded = await this.loader.load({ buffer: Buffer.concat(parts), mimeType: String(document.mime_type), filename: String(document.original_filename), metadata: {
        document_id: documentId, document_title: document.title, chatbot_id: document.chatbot_id, chatbot_code: document.chatbot_code,
        category: document.category, department: document.department, language: document.language, status: document.status,
      } });
      // Checked before splitting, because the two failures look identical downstream and only one
      // of them is the person's to fix. An empty extraction almost always means a scanned PDF, and
      // "produced no chunks" left everybody guessing — including the dashboard, which showed
      // FAILED and nothing else.
      const extracted = loaded.reduce((total, part) => total + part.pageContent.trim().length, 0);
      if (!extracted) {
        const producer = loaded.find((part) => typeof part.metadata.producer === 'string')?.metadata.producer as string | undefined;
        throw new Error(noTextExtracted(String(document.mime_type), String(document.original_filename), producer));
      }
      const chunks = await this.splitter.split(loaded);
      if (!chunks.length) throw new Error(`Teks berhasil dibaca (${extracted} karakter) tetapi tidak bisa dipotong menjadi bagian. Laporkan berkas ini.`);
      const vectors = await this.embedding.embedDocuments(chunks.map((chunk) => chunk.pageContent));
      const expectedDimension = Number(process.env.EMBEDDING_DIMENSION ?? vectors[0]!.length);
      if (vectors.some((vector) => vector.length !== expectedDimension)) throw new Error(`Embedding dimension mismatch; expected ${expectedDimension}`);
      await this.vectors.deleteByDocument(documentId);
      await this.database.transaction(async (client) => {
        await client.query('DELETE FROM knowledge_chunks WHERE document_id=$1', [documentId]);
        for (let index = 0; index < chunks.length; index += 1) {
          const chunk = chunks[index]!; const vector = vectors[index]!; const id = randomUUID();
          chunk.metadata = { ...chunk.metadata, chunk_id: id, chunk_index: index };
          await client.query(`INSERT INTO knowledge_chunks(id,document_id,chatbot_id,chunk_index,content,embedding,metadata,token_count)
            VALUES($1,$2,$3,$4,$5,$6::vector,$7,$8)`, [id, documentId, document.chatbot_id, index, chunk.pageContent, `[${vector.join(',')}]`, JSON.stringify(chunk.metadata), Math.ceil(chunk.pageContent.length / 4)]);
        }
      });
      const ids = chunks.map((chunk) => String(chunk.metadata.chunk_id));
      await this.vectors.addVectors(vectors, chunks as Document[], ids);
      await this.database.query(`UPDATE knowledge_documents SET processing_status='READY', embedding_model=$2, embedding_dimension=$3, updated_at=now() WHERE id=$1`, [documentId, process.env.OPENROUTER_EMBEDDING_MODEL, expectedDimension]);
      this.logger.log(`Ingested document ${documentId} into ${chunks.length} chunks`);
      return { document_id: documentId, chunks: chunks.length, status: 'READY' };
    } catch (error) {
      await this.database.query(`UPDATE knowledge_documents SET processing_status='FAILED', error_message=$2, updated_at=now() WHERE id=$1`, [documentId, error instanceof Error ? error.message : String(error)]);
      throw error;
    }
  }

  /**
   * Requeue a document that exhausted its ingestion attempts. The browser never calls `process`
   * directly: extraction and embedding can take long enough to outlive an HTTP request, so this
   * goes through the same BullMQ worker path as an initial upload.
   */
  async retry(documentId: string) {
    const result = await this.database.query<{ processing_status: string }>(
      'SELECT processing_status FROM knowledge_documents WHERE id=$1', [documentId],
    );
    const document = result.rows[0];
    if (!document) throw new NotFoundException(`Knowledge document ${documentId} not found`);
    if (document.processing_status === ARCHIVED) throw new ConflictException(ARCHIVED_REFUSAL);
    if (document.processing_status !== 'FAILED') {
      throw new ConflictException(`Only FAILED documents can be retried (current status: ${document.processing_status})`);
    }

    await this.database.query(
      `UPDATE knowledge_documents SET processing_status='QUEUED', error_message=NULL, updated_at=now() WHERE id=$1`,
      [documentId],
    );
    // A failed BullMQ job is retained for diagnostics, so retrying with its original jobId would
    // return that old failed job instead of enqueueing new work.
    await this.ingestionQueue.add('ingest-document', { document_id: documentId }, {
      jobId: `retry-${documentId}-${Date.now()}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 500,
    });
    return { document_id: documentId, processing_status: 'QUEUED' };
  }

  async signedUrl(id: string) {
    const result = await this.database.query<{ bucket: string; object_key: string }>('SELECT bucket, object_key FROM knowledge_documents WHERE id=$1', [id]);
    if (!result.rows[0]) throw new NotFoundException(`Knowledge document ${id} not found`);
    return { url: await this.minio.signedGetUrl(result.rows[0].bucket, result.rows[0].object_key) };
  }

  private validateFile(file: Express.Multer.File) {
    if (!file) throw new BadRequestException('file is required');
    const max = Number(process.env.MAX_UPLOAD_BYTES ?? 20 * 1024 * 1024);
    if (file.size > max) throw new BadRequestException(`File exceeds ${max} bytes`);
    const extension = file.originalname.split('.').pop()?.toLowerCase() ?? '';
    if (!MIME_EXTENSIONS[file.mimetype]?.includes(extension)) throw new BadRequestException(`MIME type and extension are not allowed: ${file.mimetype} .${extension}`);
  }
}
