import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileKind } from './file-kind.ts';

describe('fileKind', () => {
  it('goes by the name first', () => {
    assert.deepEqual(fileKind('Penawaran.PDF', 'application/octet-stream'), { kind: 'pdf', format: 'PDF' });
    assert.deepEqual(fileKind('Harga.xlsx', null), { kind: 'sheet', format: 'XLSX' });
    assert.deepEqual(fileKind('Profil.pptx', null), { kind: 'slides', format: 'PPTX' });
  });
  it('then by the MIME type', () => {
    assert.deepEqual(fileKind(null, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), { kind: 'document', format: 'DOC' });
    assert.deepEqual(fileKind(null, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), { kind: 'sheet', format: 'XLS' });
    assert.deepEqual(fileKind(null, 'audio/ogg; codecs=opus'), { kind: 'audio', format: 'OGG' });
    assert.deepEqual(fileKind('foto lokasi', 'image/jpeg'), { kind: 'image', format: 'JPEG' });
  });
  it('and then by the message, or says it does not know', () => {
    assert.deepEqual(fileKind(null, null, 'video'), { kind: 'video', format: null });
    assert.deepEqual(fileKind('app.dmg', null, 'document'), { kind: 'other', format: 'DMG' });
    assert.deepEqual(fileKind(null, null, 'document'), { kind: 'other', format: null });
  });
});
