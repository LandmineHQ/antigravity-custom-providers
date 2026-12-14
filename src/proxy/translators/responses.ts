/** Gemini ↔ native OpenAI Responses items. No Chat Completions fallback or transport dependencies. */
import { randomUUID } from 'node:crypto';
import { assertUserImageParts, getImageSource, nestedFunctionResponseParts } from './images';
import { normalizeToolArgs, normalizeToolSchema, type ToolSchemas } from './utils';

type Json = Record<string, unknown>;
interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: unknown; id?: string; parts?: GeminiPart[] };
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType?: string; fileUri: string };
}
export interface ResponsesUsageMetadata {
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
  cachedContentTokenCount?: number;
  thoughtsTokenCount?: number;
}
export interface ResponsesGeminiCandidate {
  content: { parts: GeminiPart[]; role: 'model' };
  finishReason: string;
  index: number;
  /** The stream caller moves this to the Gemini response envelope. */
  usageMetadata?: ResponsesUsageMetadata;
}
export interface ResponsesRequestBody extends Json {
  model: string;
  input: Json[];
  instructions?: string;
  tools?: Json[];
  reasoning?: Json;
}

const object = (value: unknown): Json | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined;
const string = (value: unknown): string => (typeof value === 'string' ? value : '');
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const candidate = (parts: GeminiPart[], finishReason = 'OTHER'): ResponsesGeminiCandidate => ({
  content: { role: 'model', parts },
  finishReason,
  index: 0,
});
const MAX_TEXT = 2 * 1024 * 1024;
const SIGNATURE_KIND = 'openai-responses-reasoning-v1';

/** Preserve the actual reasoning item; plain thought text is not a replayable Responses item. */
function reasoningItem(value: unknown): Json | undefined {
  const item = object(value);
  if (item?.type !== 'reasoning') return undefined;
  const result: Json = { type: 'reasoning' };
  if (typeof item.id === 'string') result.id = item.id;
  if (typeof item.encrypted_content === 'string') result.encrypted_content = item.encrypted_content;
  result.summary = array(item.summary).flatMap((entry) => {
    const part = object(entry);
    return part?.type === 'summary_text' && typeof part.text === 'string'
      ? [{ type: 'summary_text', text: part.text }]
      : [];
  });
  // An invented ID/summary cannot substitute for the server's opaque reasoning state.
  return result.id || result.encrypted_content ? result : undefined;
}
function signature(item: Json, model?: string): string | undefined {
  const native = reasoningItem(item);
  if (!native) return undefined;
  const data = JSON.stringify({ kind: SIGNATURE_KIND, model, item: native });
  return data.length <= MAX_TEXT ? Buffer.from(data).toString('base64') : undefined;
}
/** Decode a proxy-invented Responses reasoning token if it replays for this model. */
export function decodeResponsesReplayReasoning(value: unknown, model?: string): Json | undefined {
  if (typeof value !== 'string' || value.length > MAX_TEXT * 2) return undefined;
  try {
    const decoded = object(JSON.parse(Buffer.from(value, 'base64').toString('utf8')));
    if (decoded?.kind !== SIGNATURE_KIND || (model !== undefined && decoded.model && decoded.model !== model))
      return undefined;
    return reasoningItem(decoded.item);
  } catch {
    return undefined;
  }
}
function replayItem(value: unknown, model: string): Json | undefined {
  return decodeResponsesReplayReasoning(value, model);
}
/**
 * True when this `thoughtSignature` is the opaque token this proxy invents so an OpenAI Responses
 * reasoning item survives in Gemini-shaped history. Google validates the signatures it issued and
 * rejects a foreign blob with INVALID_THOUGHT_SIGNATURE, so a native request must not carry one.
 */
export function isProviderReplaySignature(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > MAX_TEXT * 2) return false;
  try {
    const decoded = object(JSON.parse(Buffer.from(value, 'base64').toString('utf8')));
    return decoded?.kind === SIGNATURE_KIND;
  } catch {
    return false;
  }
}
function contentParts(parts: GeminiPart[]): Json[] {
  return parts.flatMap((part): Json[] => {
    if (part.thought) return [];
    const image = getImageSource(part);
    if (image)
      return [
        {
          type: 'input_image',
          image_url: image.type === 'url' ? image.url : `data:${image.media_type};base64,${image.data}`,
        },
      ];
    if (typeof part.text === 'string') return [{ type: 'input_text', text: part.text }];
    if (part.fileData)
      return [
        {
          type: 'input_text',
          text: `[File reference: ${part.fileData.fileUri} (${part.fileData.mimeType || 'unknown'})]`,
        },
      ];
    if (part.inlineData)
      return [
        {
          type: 'input_text',
          text: `[Inline data: ${part.inlineData.mimeType}, length: ${part.inlineData.data.length} chars]`,
        },
      ];
    return [];
  });
}
function message(role: string, content: Json[]): Json | undefined {
  if (!content.length) return undefined;
  return {
    type: 'message',
    role,
    content: content.every((part) => part.type === 'input_text')
      ? content.map((part) => part.text).join('')
      : [...content],
  };
}
function reasoningOptions(body: Json, generation: Json): Json | undefined {
  const existing = object(body.reasoning);
  const thinking = object(generation.thinkingConfig);
  const effort = body.reasoningEffort ?? body.reasoning_effort ?? existing?.effort ?? thinking?.thinkingLevel;
  const result: Json = {};
  if (typeof effort === 'string' && effort && effort.toLowerCase() !== 'default') {
    result.effort = effort.toLowerCase() === 'max' ? 'high' : effort.toLowerCase();
  } else if (typeof thinking?.thinkingBudget === 'number') {
    const budget = thinking.thinkingBudget;
    // A negative budget requests automatic thinking, so leave provider defaults intact.
    if (budget >= 0)
      result.effort = budget === 0 ? 'none' : budget <= 1024 ? 'low' : budget <= 8192 ? 'medium' : 'high';
  }
  if (typeof existing?.summary === 'string') result.summary = existing.summary;
  return Object.keys(result).length ? result : undefined;
}

export function mapGeminiToResponses(body: unknown, modelName: string, _stateKey = modelName): ResponsesRequestBody {
  const source = object(body) || {};
  const generation = object(source.generationConfig) || {};
  const input: Json[] = [];
  const instructions: string[] = [];
  const historyIds = new Map<string, string[]>();
  const replayed = new Set<string>();
  const feedback: Json[] = [];
  const flushFeedback = () => {
    const item = message('user', feedback);
    if (item) input.push(item);
    feedback.length = 0;
  };
  const systemParts = array(object(source.systemInstruction)?.parts) as GeminiPart[];
  assertUserImageParts(systemParts, 'system');
  const systemText = systemParts
    .filter((part) => !part.thought)
    .map((part) => part.text || '')
    .join('');
  if (systemText) instructions.push(systemText);

  for (const value of array(source.contents)) {
    const turn = object(value);
    if (!turn) continue;
    const parts = array(turn.parts) as GeminiPart[];
    const role = turn.role === 'model' ? 'assistant' : string(turn.role) || 'user';
    assertUserImageParts(parts, role === 'assistant' ? 'model' : role);
    if (role === 'system' || role === 'developer') {
      const text = parts
        .filter((part) => !part.thought)
        .map((part) => part.text || '')
        .join('');
      if (text) instructions.push(text);
      continue;
    }
    const hasResults = parts.some((part) => part.functionResponse);
    if (!hasResults) flushFeedback();
    if (hasResults) {
      for (const part of parts) {
        feedback.push(...contentParts([part]));
        const response = part.functionResponse;
        if (!response) continue;
        const ids = historyIds.get(response.name) || [];
        const id = response.id || ids[0];
        if (!id) throw new Error(`Responses tool result has no matching call ID: ${response.name}`);
        const matched = ids.indexOf(id);
        if (matched >= 0) ids.splice(matched, 1);
        input.push({
          type: 'function_call_output',
          call_id: id,
          output: typeof response.response === 'string' ? response.response : JSON.stringify(response.response ?? {}),
        });
        const nested = nestedFunctionResponseParts(part) as GeminiPart[];
        feedback.push(...contentParts(nested));
      }
    } else if (role === 'assistant') {
      let text = '';
      const flushText = () => {
        if (text) input.push({ type: 'message', role: 'assistant', content: text });
        text = '';
      };
      for (const part of parts) {
        if (part.thought) {
          const native = replayItem(part.thoughtSignature, modelName);
          if (native && !replayed.has(part.thoughtSignature!)) {
            flushText();
            input.push(native);
            replayed.add(part.thoughtSignature!);
          }
        } else if (part.functionCall) {
          flushText();
          const call = part.functionCall;
          const id = call.id || `call_${randomUUID().replace(/-/g, '')}`;
          const ids = historyIds.get(call.name) || [];
          ids.push(id);
          historyIds.set(call.name, ids);
          input.push({
            type: 'function_call',
            call_id: id,
            name: call.name,
            arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args ?? {}),
          });
        } else text += part.text || '';
      }
      flushText();
    } else {
      if (role !== 'user') throw new Error(`Unsupported Responses message role: ${role}`);
      const item = message(role, contentParts(parts));
      if (item) input.push(item);
    }
  }
  flushFeedback();
  const result: ResponsesRequestBody = {
    model: modelName,
    input,
    store: false,
    include: ['reasoning.encrypted_content'],
  };
  if (instructions.length) result.instructions = instructions.join('\n');
  if (typeof generation.maxOutputTokens === 'number') result.max_output_tokens = generation.maxOutputTokens;
  if (typeof generation.temperature === 'number') result.temperature = generation.temperature;
  if (typeof generation.topP === 'number') result.top_p = generation.topP;
  const reasoning = reasoningOptions(source, generation);
  if (reasoning) result.reasoning = reasoning;
  const tools = array(source.tools)
    .flatMap((group) => array(object(group)?.functionDeclarations))
    .flatMap((value): Json[] => {
      const declaration = object(value);
      if (!declaration || typeof declaration.name !== 'string') return [];
      return [
        {
          type: 'function',
          name: declaration.name,
          description: string(declaration.description),
          parameters: normalizeToolSchema(
            object(declaration.parametersJsonSchema) ??
              object(declaration.parameters) ?? { type: 'object', properties: {} },
          ),
        },
      ];
    });
  if (tools.length) result.tools = tools;
  const toolConfig = object(object(source.toolConfig)?.functionCallingConfig);
  const mode = string(toolConfig?.mode).toUpperCase();
  if (mode === 'NONE') result.tool_choice = 'none';
  else if (mode === 'AUTO') result.tool_choice = 'auto';
  else if (mode === 'ANY') {
    const allowed = array(toolConfig?.allowedFunctionNames);
    result.tool_choice =
      allowed.length === 1 && typeof allowed[0] === 'string' ? { type: 'function', name: allowed[0] } : 'required';
  }
  return result;
}

function usage(value: unknown): ResponsesUsageMetadata | undefined {
  const data = object(value);
  if (!data) return undefined;
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);
  const input = number(data.input_tokens),
    output = number(data.output_tokens);
  const result: ResponsesUsageMetadata = {
    promptTokenCount: input,
    candidatesTokenCount: output,
    totalTokenCount: typeof data.total_tokens === 'number' ? number(data.total_tokens) : input + output,
  };
  const cached = object(data.input_tokens_details)?.cached_tokens;
  const thoughts = object(data.output_tokens_details)?.reasoning_tokens;
  if (typeof cached === 'number') result.cachedContentTokenCount = number(cached);
  if (typeof thoughts === 'number') result.thoughtsTokenCount = number(thoughts);
  return result;
}
function checkError(response: Json): void {
  if (response.error || response.status === 'failed' || response.status === 'cancelled') {
    const detail = object(response.error);
    throw new Error(
      string(detail?.message) || string(response.message) || `Responses request ${response.status || 'failed'}`,
    );
  }
}
function finish(response: Json): string {
  if (response.status === 'incomplete') {
    const reason = object(response.incomplete_details)?.reason;
    return reason === 'max_output_tokens' ? 'MAX_TOKENS' : reason === 'content_filter' ? 'SAFETY' : 'OTHER';
  }
  return !response.status || response.status === 'completed' ? 'STOP' : 'OTHER';
}
function functionPart(item: Json, schemas?: ToolSchemas): GeminiPart {
  const name = string(item.name);
  if (!name) throw new Error('Responses function call is missing its name.');
  let args: unknown = item.arguments ?? '{}';
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args || '{}');
    } catch {
      throw new Error(`Responses function call has invalid JSON arguments: ${name}`);
    }
  }
  if (!object(args)) throw new Error(`Responses function call arguments must be an object: ${name}`);
  const id = string(item.call_id) || string(item.id);
  if (!id) throw new Error(`Responses function call is missing its call ID: ${name}`);
  return { functionCall: { id, name, args: normalizeToolArgs(name, args as Json, schemas) } };
}
function reasoningText(item: Json): string {
  const summary = array(item.summary)
    .map((part) => string(object(part)?.text))
    .join('');
  return (
    summary ||
    array(item.content)
      .map((part) => string(object(part)?.text))
      .join('')
  );
}
function outputParts(output: unknown[], model: string, schemas?: ToolSchemas): GeminiPart[] {
  return output.flatMap((value): GeminiPart[] => {
    const item = object(value);
    if (!item) return [];
    if (item.type === 'reasoning') {
      const text = reasoningText(item),
        thoughtSignature = signature(item, model);
      return text || thoughtSignature
        ? [{ text, thought: true, ...(thoughtSignature ? { thoughtSignature } : {}) }]
        : [];
    }
    if (item.type === 'function_call')
      return item.status === 'incomplete' || item.status === 'in_progress' ? [] : [functionPart(item, schemas)];
    if (item.type === 'message')
      return array(item.content).flatMap((value): GeminiPart[] => {
        const part = object(value);
        if (part?.type === 'output_text' && typeof part.text === 'string') return [{ text: part.text }];
        if (part?.type === 'refusal' && typeof part.refusal === 'string') return [{ text: part.refusal }];
        return [];
      });
    if (item.type === 'image_generation_call' && typeof item.result === 'string') {
      const format = string(item.output_format) || 'png';
      return [{ inlineData: { mimeType: `image/${format === 'jpg' ? 'jpeg' : format}`, data: item.result } }];
    }
    return [];
  });
}
export function mapResponsesToGemini(response: unknown, _stateKey: string, toolSchemas?: ToolSchemas) {
  const data = object(response);
  if (!data) throw new Error('Invalid Responses response.');
  checkError(data);
  if (!Array.isArray(data.output)) throw new Error('Invalid Responses response: expected output items.');
  const output =
    data.status === 'incomplete'
      ? data.output.filter((value) => {
          const item = object(value);
          return item?.type !== 'function_call' || item.status === 'completed';
        })
      : data.output;
  const parts = outputParts(output, string(data.model), toolSchemas);
  const result: { candidates: ResponsesGeminiCandidate[]; usageMetadata?: ResponsesUsageMetadata } = {
    candidates: [candidate(parts, finish(data))],
  };
  if (data.output.some((value) => array(object(value)?.content).some((part) => object(part)?.type === 'refusal')))
    result.candidates[0].finishReason = 'SAFETY';
  const metadata = usage(data.usage);
  if (metadata) result.usageMetadata = metadata;
  return result;
}

interface StreamItem {
  id: string;
  type: string;
  name: string;
  callId: string;
  arguments: string;
  status: string;
  texts: Map<string, string>;
  emitted: boolean;
  signatureEmitted: boolean;
}
interface StreamState {
  items: Map<string, StreamItem>;
  aliases: Map<string, string>;
  sequences: Set<number>;
  model: string;
  updatedAt: number;
  characters: number;
  refused: boolean;
}
const streams = new Map<string, StreamState>();
const completedStreams = new Map<string, number>();
const streamId = (stateKey: string, streamKey?: string) => JSON.stringify([stateKey, streamKey ?? stateKey]);
const STREAM_TTL = 10 * 60_000;
function pruneStreams(): void {
  const now = Date.now();
  for (const [key, state] of streams) if (now - state.updatedAt > STREAM_TTL) streams.delete(key);
  for (const [key, timestamp] of completedStreams) if (now - timestamp > 60_000) completedStreams.delete(key);
  while (completedStreams.size > 512) completedStreams.delete(completedStreams.keys().next().value!);
}
/** Call in the request's finally block on completion, disconnect, abort, or parse failure. */
export function cleanupResponsesStream(stateKey: string, streamKey?: string): void {
  if (streamKey !== undefined) {
    const id = streamId(stateKey, streamKey);
    streams.delete(id);
    completedStreams.delete(id);
    return;
  }
  for (const map of [streams, completedStreams]) {
    for (const key of map.keys()) if ((JSON.parse(key) as string[])[0] === stateKey) map.delete(key);
  }
}
/** Accept a parsed event, a named SSE { event, data } envelope, or one complete SSE frame. */
function eventData(chunk: unknown): Json | undefined {
  if (chunk === '[DONE]') return { type: 'responses.done' };
  if (typeof chunk === 'string') {
    const lines = chunk.split(/\r?\n/);
    const data = lines
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    const event = lines
      .find((line) => line.startsWith('event:'))
      ?.slice(6)
      .trim();
    if (data) return eventData({ event, data });
    return eventData(JSON.parse(chunk));
  }
  const value = object(chunk);
  if (!value) return undefined;
  if (typeof value.type === 'string') return value;
  if ('data' in value) {
    if (value.data === '[DONE]') return { type: 'responses.done' };
    const parsed = typeof value.data === 'string' ? object(JSON.parse(value.data)) : object(value.data);
    return parsed ? { ...parsed, type: parsed.type || value.event } : undefined;
  }
  return undefined;
}
function streamItem(state: StreamState, event: Json, native?: Json): StreamItem {
  const nativeId = string(native?.id) || string(event.item_id);
  const index = String(event.output_index ?? '0');
  const key = (nativeId && state.aliases.get(nativeId)) || index;
  let item = state.items.get(key);
  if (!item) {
    if (state.items.size >= 256) throw new Error('Responses stream has too many output items.');
    item = {
      id: nativeId,
      type: '',
      name: '',
      callId: '',
      arguments: '',
      status: '',
      texts: new Map(),
      emitted: false,
      signatureEmitted: false,
    };
    state.items.set(key, item);
  }
  if (nativeId) {
    item.id = nativeId;
    state.aliases.set(nativeId, key);
  }
  if (typeof native?.type === 'string') item.type = native.type;
  if (typeof native?.name === 'string') item.name = native.name;
  if (typeof native?.call_id === 'string') item.callId = native.call_id;
  if (typeof native?.status === 'string') item.status = native.status;
  return item;
}
function account(state: StreamState, length: number): void {
  state.characters += length;
  if (state.characters > MAX_TEXT) throw new Error('Responses stream exceeds the translation size limit.');
}
function textParts(
  state: StreamState,
  item: StreamItem,
  key: string,
  text: string,
  delta: boolean,
  thought = false,
): GeminiPart[] {
  const previous = item.texts.get(key) || '';
  if (!delta && text === previous) return [];
  if (!delta && !text.startsWith(previous))
    throw new Error('Responses text snapshot does not match its streamed prefix.');
  const addition = delta ? text : text.slice(previous.length);
  account(state, addition.length);
  item.texts.set(key, delta ? previous + text : text);
  return addition ? [{ text: addition, ...(thought ? { thought: true } : {}) }] : [];
}
function toolParts(item: StreamItem, schemas?: ToolSchemas): GeminiPart[] {
  if (item.emitted || item.type !== 'function_call' || item.status === 'incomplete' || item.status === 'in_progress')
    return [];
  const part = functionPart({ name: item.name, call_id: item.callId, id: item.id, arguments: item.arguments }, schemas);
  item.emitted = true;
  return [part];
}
function snapshotParts(state: StreamState, event: Json, native: Json, schemas?: ToolSchemas): GeminiPart[] {
  const item = streamItem(state, event, native);
  if (native.type === 'function_call') {
    item.status = string(native.status) || 'completed';
    if (typeof native.arguments === 'string') item.arguments = native.arguments;
    return toolParts(item, schemas);
  }
  if (native.type === 'message')
    return array(native.content).flatMap((value, index): GeminiPart[] => {
      const part = object(value);
      if (part?.type === 'refusal') state.refused = true;
      return part?.type === 'output_text'
        ? textParts(state, item, `text:${index}`, string(part.text), false)
        : part?.type === 'refusal'
          ? textParts(state, item, `refusal:${index}`, string(part.refusal), false)
          : [];
    });
  if (native.type === 'reasoning') {
    const parts: GeminiPart[] = [];
    const summaries = array(native.summary);
    const blocks = summaries.length ? summaries : array(native.content);
    blocks.forEach((part, index) =>
      parts.push(
        ...textParts(
          state,
          item,
          `${summaries.length ? 'summary' : 'reasoning'}:${index}`,
          string(object(part)?.text),
          false,
          true,
        ),
      ),
    );
    if (!item.signatureEmitted) {
      const thoughtSignature = signature(native, state.model);
      if (thoughtSignature) {
        if (parts.length) parts[parts.length - 1].thoughtSignature = thoughtSignature;
        else parts.push({ text: '', thought: true, thoughtSignature });
        item.signatureEmitted = true;
      }
    }
    return parts;
  }
  if (native.type === 'image_generation_call' && !item.emitted && typeof native.result === 'string') {
    item.emitted = true;
    return outputParts([native], state.model, schemas);
  }
  return [];
}

export function mapResponsesChunkToGemini(
  chunk: unknown,
  stateKey: string,
  streamKey?: string,
  toolSchemas?: ToolSchemas,
): ResponsesGeminiCandidate | null {
  const key = streamId(stateKey, streamKey);
  try {
    const event = eventData(chunk);
    if (!event || typeof event.type !== 'string') return null;
    if (event.type === 'error' || ['response.failed', 'response.cancelled', 'response.canceled'].includes(event.type)) {
      const response = object(event.response);
      const error = object(response?.error) || object(event.error);
      throw new Error(string(error?.message) || string(event.message) || `Responses stream ${event.type}`);
    }
    if (!event.type.startsWith('response.') && event.type !== 'responses.done') return null;
    pruneStreams();
    if (completedStreams.has(key)) return null;
    let state = streams.get(key);
    if (!state) {
      // A bare [DONE] must not manufacture a successful completion.
      if (event.type === 'responses.done') return null;
      if (streams.size >= 256) throw new Error('Too many active Responses streams.');
      state = {
        items: new Map(),
        aliases: new Map(),
        sequences: new Set(),
        model: '',
        updatedAt: Date.now(),
        characters: 0,
        refused: false,
      };
      streams.set(key, state);
    }
    state.updatedAt = Date.now();
    if (typeof event.sequence_number === 'number') {
      if (state.sequences.has(event.sequence_number)) return null;
      if (state.sequences.size >= 100_000) throw new Error('Responses stream has too many events.');
      state.sequences.add(event.sequence_number);
    }
    const response = object(event.response);
    if (response) {
      checkError(response);
      if (typeof response.model === 'string') state.model = response.model;
    }
    const parts: GeminiPart[] = [];
    const type = event.type;
    if (type === 'response.output_item.added') {
      const native = object(event.item);
      if (native) {
        const item = streamItem(state, event, native);
        if (typeof native.arguments === 'string') item.arguments = native.arguments;
      }
    } else if (type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done') {
      const item = streamItem(state, event);
      item.type = 'function_call';
      if (typeof event.name === 'string') item.name = event.name;
      if (typeof event.call_id === 'string') item.callId = event.call_id;
      if (!item.emitted) {
        if (type.endsWith('.delta')) {
          const delta = string(event.delta);
          account(state, delta.length);
          item.arguments += delta;
        } else if (typeof event.arguments === 'string') item.arguments = event.arguments;
      }
    } else if (
      [
        'response.output_text.delta',
        'response.output_text.done',
        'response.refusal.delta',
        'response.refusal.done',
        'response.reasoning_summary_text.delta',
        'response.reasoning_summary_text.done',
        'response.reasoning_text.delta',
        'response.reasoning_text.done',
      ].includes(type)
    ) {
      const item = streamItem(state, event);
      const thought = type.includes('.reasoning');
      if (type.includes('.refusal')) state.refused = true;
      const kind = type.includes('summary')
        ? 'summary'
        : thought
          ? 'reasoning'
          : type.includes('refusal')
            ? 'refusal'
            : 'text';
      const index = type.includes('summary') ? (event.summary_index ?? 0) : (event.content_index ?? 0);
      const delta = type.endsWith('.delta');
      const text = string(delta ? event.delta : (event.text ?? event.refusal));
      parts.push(...textParts(state, item, `${kind}:${index}`, text, delta, thought));
    } else if (type === 'response.output_item.done') {
      const native = object(event.item);
      if (native) parts.push(...snapshotParts(state, event, native, toolSchemas));
    } else if (['response.completed', 'response.incomplete', 'responses.done'].includes(type)) {
      const terminal: Json = {
        ...response,
        status: response?.status || (type === 'response.incomplete' ? 'incomplete' : 'completed'),
      };
      const incomplete = terminal.status === 'incomplete';
      for (const [index, value] of array(terminal.output).entries()) {
        const native = object(value);
        // A budget-limited call may end halfway through its arguments. Never execute it.
        if (native && !(incomplete && native.type === 'function_call' && native.status !== 'completed'))
          parts.push(...snapshotParts(state, { output_index: index }, native, toolSchemas));
      }
      if (!incomplete) for (const item of state.items.values()) parts.push(...toolParts(item, toolSchemas));
      const result = candidate(parts, state.refused ? 'SAFETY' : finish(terminal));
      const metadata = usage(terminal.usage);
      if (metadata) result.usageMetadata = metadata;
      streams.delete(key);
      completedStreams.set(key, Date.now());
      return result;
    }
    return parts.length ? candidate(parts) : null;
  } catch (error) {
    // Do not leave partial arguments available to a retry, abort, or another request.
    streams.delete(key);
    completedStreams.delete(key);
    throw error;
  }
}
