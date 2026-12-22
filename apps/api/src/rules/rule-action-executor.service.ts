import { Injectable } from '@nestjs/common';
import { RuleActionSchema, type CompiledRule } from '@integra/shared';

export interface ActionResolution {
  route?: string;
  department?: string;
  handoff?: { type: 'HUMAN_HANDOFF' | 'HUMAN_TRIAGE'; reason?: string; rule_id: string };
  rag_enabled?: boolean;
  rag_filter?: Record<string, unknown>;
  tool?: string;
  direct_reply?: string;
  deferred?: boolean;
  auto_send?: boolean;
  reply_language?: string;
  rejected?: boolean;
  stopped?: boolean;
}

@Injectable()
export class RuleActionExecutorService {
  execute(matches: CompiledRule[]): { actions: Array<{ type: string; payload: Record<string, unknown>; rule_id: string; priority: number }>; resolution: ActionResolution } {
    const resolution: ActionResolution = {};
    const actions: Array<{ type: string; payload: Record<string, unknown>; rule_id: string; priority: number }> = [];
    for (const rule of matches) {
      for (const rawAction of rule.actions) {
        const action = RuleActionSchema.parse(rawAction);
        actions.push({ ...action, rule_id: rule.id, priority: rule.priority });
        this.apply(resolution, action.type, action.payload, rule.id);
      }
    }
    return { actions, resolution };
  }

  private apply(resolution: ActionResolution, type: string, payload: Record<string, unknown>, ruleId: string) {
    switch (type) {
      case 'SET_ROUTE': resolution.route = String(payload.route); break;
      case 'SET_DEPARTMENT': resolution.department = String(payload.department); resolution.route ??= String(payload.department); break;
      case 'HUMAN_HANDOFF': resolution.handoff ??= { type, reason: payload.reason ? String(payload.reason) : undefined, rule_id: ruleId }; resolution.route = 'HUMAN_HANDOFF'; resolution.auto_send = false; break;
      case 'HUMAN_TRIAGE': resolution.handoff ??= { type, reason: payload.reason ? String(payload.reason) : undefined, rule_id: ruleId }; resolution.route ??= 'HUMAN_TRIAGE'; resolution.auto_send = false; break;
      case 'ENABLE_RAG': resolution.rag_enabled ??= true; break;
      case 'DISABLE_RAG': resolution.rag_enabled = false; break;
      case 'SET_RAG_FILTER': resolution.rag_filter = { ...(resolution.rag_filter ?? {}), ...payload }; break;
      case 'USE_TOOL': resolution.tool ??= String(payload.tool); resolution.route ??= 'TOOL'; break;
      case 'DIRECT_REPLY': resolution.direct_reply ??= String(payload.text ?? ''); resolution.route ??= 'DIRECT'; break;
      case 'DEFER': resolution.deferred = true; resolution.auto_send = false; resolution.route ??= 'DEFER'; break;
      case 'BLOCK_AUTO_SEND': resolution.auto_send = false; break;
      case 'SET_REPLY_LANGUAGE': resolution.reply_language ??= String(payload.language); break;
      case 'REJECT_RESPONSE': resolution.rejected = true; resolution.auto_send = false; break;
      case 'SKIP': resolution.route = 'END'; resolution.stopped = true; break;
      case 'STOP': resolution.route = String(payload.route ?? 'END'); resolution.stopped = true; break;
    }
  }
}
