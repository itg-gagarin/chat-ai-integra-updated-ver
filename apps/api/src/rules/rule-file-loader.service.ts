import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { extname, relative, resolve } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { parse } from 'yaml';

export interface LoadedRuleFile {
  absolutePath: string;
  sourceFile: string;
  sourceHash: string;
  rawYaml: string;
  document: unknown;
  loadedAt: string;
}

@Injectable()
export class RuleFileLoaderService {
  private readonly logger = new Logger(RuleFileLoaderService.name);

  async load(directory = process.env.RULES_DIR ?? resolve(process.cwd(), '../../rule')): Promise<LoadedRuleFile[]> {
    let root = resolve(directory);
    let paths = await this.walk(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const localRoot = resolve(process.cwd(), '../../rule');
    if (paths.length === 0 && process.env.NODE_ENV !== 'production' && root !== localRoot) {
      const localPaths = await this.walk(localRoot).catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? [] : Promise.reject(error));
      if (localPaths.length) {
        this.logger.warn(`Configured rules directory ${root} is unavailable; using development directory ${localRoot}`);
        root = localRoot;
        paths = localPaths;
      }
    }
    if (paths.length === 0) {
      const message = `No YAML rule files found in ${root}`;
      if (process.env.RULES_REQUIRED !== 'false') throw new Error(message);
      this.logger.warn(message);
      return [];
    }
    return Promise.all(paths.sort().map(async (absolutePath) => {
      const rawYaml = await readFile(absolutePath, 'utf8');
      try {
        return {
          absolutePath,
          sourceFile: relative(root, absolutePath),
          sourceHash: createHash('sha256').update(rawYaml).digest('hex'),
          rawYaml,
          document: parse(rawYaml),
          loadedAt: new Date().toISOString(),
        };
      } catch (error) {
        throw new Error(`Invalid YAML syntax in ${absolutePath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }));
  }

  private async walk(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const nested = await Promise.all(entries.map(async (entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) return this.walk(path);
      return ['.yaml', '.yml'].includes(extname(entry.name).toLowerCase()) ? [path] : [];
    }));
    return nested.flat();
  }
}
