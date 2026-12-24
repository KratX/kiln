import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { LanguageSchema, MAX_CODE_BYTES } from '@kiln/shared';

const CreateSnippetSchema = z.object({
  title: z.string().trim().min(1).max(80),
  language: LanguageSchema,
  code: z.string().refine((s) => Buffer.byteLength(s, 'utf8') <= MAX_CODE_BYTES, {
    message: `Code exceeds ${MAX_CODE_BYTES} bytes`,
  }),
});

export interface SnippetRecord {
  readonly id: string;
  readonly title: string;
  readonly language: string;
  readonly code: string;
  readonly createdAt: string;
}

export function registerSnippetRoutes(app: FastifyInstance): void {
  const memorySnippets = new Map<string, SnippetRecord>();

  app.get('/api/snippets', async () => ({
    snippets: [...memorySnippets.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  }));

  app.post('/api/snippets', async (req, reply) => {
    const parsed = CreateSnippetSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid snippet', details: parsed.error.flatten() });
    }
    const record: SnippetRecord = {
      id: randomUUID(),
      title: parsed.data.title,
      language: parsed.data.language,
      code: parsed.data.code,
      createdAt: new Date().toISOString(),
    };
    memorySnippets.set(record.id, record);
    return reply.code(201).send(record);
  });

  app.delete<{ Params: { id: string } }>('/api/snippets/:id', async (req, reply) => {
    const existed = memorySnippets.delete(req.params.id);
    if (!existed) return reply.code(404).send({ error: 'Snippet not found' });
    return reply.code(200).send({ deleted: true });
  });
}
