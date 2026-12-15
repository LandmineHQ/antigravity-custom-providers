"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.appendModelSystemPrompt = appendModelSystemPrompt;
exports.isAntigravityCompactionRequest = isAntigravityCompactionRequest;
exports.trimContext = trimContext;
exports.applyRequestOptions = applyRequestOptions;
exports.parseRetryAfter = parseRetryAfter;
const responses_1 = require("./translators/responses");
/**
 * Append a model's configured system prompt after Antigravity's own system
 * instruction. The IDE's instruction carries tool and agent rules, so it is kept
 * first and never replaced. Returns the same body when there is nothing to add.
 */
function appendModelSystemPrompt(body, systemPrompt) {
    const text = systemPrompt?.trim();
    if (!text)
        return body;
    const instruction = (body.systemInstruction ?? {});
    const parts = Array.isArray(instruction.parts) ? instruction.parts : [];
    return { ...body, systemInstruction: { ...instruction, parts: [...parts, { text }] } };
}
/**
 * Fingerprints from the verified Antigravity IDE 2.5.5 language-server binary
 * and its observed live checkpoint request.
 * Only the final plain user turn can trigger it; quoted prompts, history, tool
 * output, and ordinary requests to summarize must retain the normal effort.
 */
function isAntigravityCompactionRequest(body) {
    const last = body.contents?.[body.contents.length - 1];
    if (last?.role !== 'user' || !last.parts?.length)
        return false;
    if (last.parts.some((part) => typeof part.text !== 'string' || Object.keys(part).some((key) => key !== 'text')))
        return false;
    const text = last.parts
        .map((part) => part.text)
        .join('\n')
        .replace(/\s+/g, ' ')
        .trim();
    const legacyTemplate = text.startsWith('You have been working on the task described above but have not yet completed it. Write a continuation summary that will allow you (or another instance of yourself) to resume work efficiently in a future context window where the full conversation history will NOT be available') &&
        text.includes('Do not call any tools, simply just provide the summary based on the information available in the current context window.') &&
        [
            '1. **Task Overview**',
            '2. **Progress**',
            '3. **Key Findings**',
            '4. **Active Context**',
            '5. **Next Steps**',
            '6. **Commitments & Constraints**',
        ].every((section) => text.includes(section)) &&
        text.endsWith('Wrap your response in <summary></summary> tags.');
    const sessionTemplate = text.startsWith('Your main task now is to generate a continuation summary of this session.') &&
        text.includes('Another agent will read ONLY this summary to continue the work.') &&
        [
            '1. Outstanding User Requests',
            '2. User Knowledge',
            '3. Work Accomplished',
            '4. Model Knowledge',
            '5. Files and Code',
            '6. Current Work and Next Steps',
        ].every((section) => text.includes(section)) &&
        text.endsWith('Do not call any tools. You must respond directly with the summary without calling any tools or attempting further investigation.');
    return legacyTemplate || sessionTemplate;
}
function applyCompactionEffort(result, model, format, effort) {
    // Remove competing provider knobs, including ones supplied via extraBody.
    const reasoning = result.reasoning && typeof result.reasoning === 'object' && !Array.isArray(result.reasoning)
        ? { ...result.reasoning }
        : {};
    delete reasoning.effort;
    delete reasoning.max_tokens;
    delete reasoning.enabled;
    delete result.reasoning_effort;
    delete result.reasoning;
    delete result.thinking;
    delete result.thinking_budget;
    if (result.output_config && typeof result.output_config === 'object' && !Array.isArray(result.output_config)) {
        const output = { ...result.output_config };
        delete output.effort;
        if (Object.keys(output).length)
            result.output_config = output;
        else
            delete result.output_config;
    }
    const budget = { none: 0, minimal: 1024, low: 1024, medium: 4096, high: 8192, xhigh: 16384 }[effort];
    if (format === 'openai-responses') {
        result.reasoning = { ...reasoning, effort };
    }
    else if (format === 'openai') {
        // OpenRouter's unified reasoning object also covers non-OpenAI models.
        const openRouter = model.provider === 'openrouter' || /^https:\/\/openrouter\.ai(?:\/|$)/i.test(model.apiUrl);
        if (openRouter)
            result.reasoning =
                effort === 'none' ? { ...reasoning, effort: 'none', enabled: false } : { ...reasoning, effort, enabled: true };
        else
            result.reasoning_effort = effort;
    }
    else if (format === 'anthropic') {
        if (effort === 'none')
            result.thinking = { type: 'disabled' };
        else {
            const available = Number(result.max_tokens) - 1;
            if (available < 1024 || !Number.isFinite(available))
                throw new Error('Compaction thinking requires maxOutputTokens greater than 1024 for Anthropic; use none to disable it.');
            result.thinking = { type: 'enabled', budget_tokens: Math.min(budget, available) };
            delete result.temperature;
            delete result.top_p;
            delete result.top_k;
        }
    }
    else {
        const generation = { ...(result.generationConfig || {}) };
        if (model.gateway) {
            // Gateway aliases do not reveal the eventual provider. Preserve the
            // explicit compaction choice for its provider-specific mapping instead.
            delete generation.thinkingConfig;
            generation.compactionReasoningEffort = effort;
            result.generationConfig = generation;
            return;
        }
        const name = (model.externalModelName || model.name).replace(/^models\//, '').toLowerCase();
        const version = name.match(/(?:^|\/)gemini-(\d+)(?:[.-]|$)/);
        if (version && Number(version[1]) >= 3) {
            // Gemini 3+ uses levels. Pro and newer Flash families cannot all use
            // minimal, so only request it from known supporting Flash families.
            const minimal = /(?:^|\/)gemini-(?:3-flash|3\.1-flash-lite|3\.5-flash-lite|3\.6-flash)(?:-|$)/.test(name);
            const level = effort === 'high' || effort === 'xhigh'
                ? 'HIGH'
                : effort === 'medium'
                    ? 'MEDIUM'
                    : minimal && (effort === 'none' || effort === 'minimal')
                        ? 'MINIMAL'
                        : 'LOW';
            generation.thinkingConfig = {
                thinkingLevel: /^gemini-3-pro(?:-|$)/.test(name) && level === 'MEDIUM' ? 'HIGH' : level,
            };
        }
        else {
            // Gemini 2.5 Pro has an always-on minimum of 128 tokens.
            generation.thinkingConfig = {
                thinkingBudget: effort === 'none' && /(?:^|\/)gemini-2\.5-pro(?:-|$)/.test(name) ? 128 : budget,
            };
        }
        result.generationConfig = generation;
    }
}
function applyExplicitReasoningWire(result, model, format) {
    if (model.reasoningEffortWire === undefined)
        return;
    const wire = model.reasoningEffortWire;
    if (format === 'openai' || format === 'openai-responses') {
        delete result.reasoning_effort;
        const reasoning = result.reasoning && typeof result.reasoning === 'object' && !Array.isArray(result.reasoning)
            ? { ...result.reasoning }
            : {};
        delete reasoning.effort;
        delete reasoning.enabled;
        delete reasoning.max_tokens;
        if (format === 'openai-responses' && wire !== null)
            reasoning.effort = wire;
        if (Object.keys(reasoning).length)
            result.reasoning = reasoning;
        else
            delete result.reasoning;
        if (format === 'openai' && wire !== null)
            result.reasoning_effort = wire;
        return;
    }
    if (format === 'anthropic') {
        // Effort is an output_config setting; do not turn adaptive thinking on or
        // rewrite a caller's separate thinking configuration here.
        const output = result.output_config && typeof result.output_config === 'object' && !Array.isArray(result.output_config)
            ? { ...result.output_config }
            : {};
        delete output.effort;
        if (wire !== null)
            output.effort = wire;
        if (Object.keys(output).length)
            result.output_config = output;
        else
            delete result.output_config;
        return;
    }
    if (format === 'google') {
        const generation = result.generationConfig && typeof result.generationConfig === 'object' && !Array.isArray(result.generationConfig)
            ? { ...result.generationConfig }
            : {};
        const thinking = generation.thinkingConfig && typeof generation.thinkingConfig === 'object' && !Array.isArray(generation.thinkingConfig)
            ? { ...generation.thinkingConfig }
            : {};
        delete thinking.thinkingLevel;
        if (wire !== null) {
            // An explicit level and a token budget are competing controls. The
            // selected wire level wins; null means omit the level and leave an
            // independently supplied budget untouched.
            delete thinking.thinkingBudget;
            thinking.thinkingLevel = wire;
        }
        if (Object.keys(thinking).length)
            generation.thinkingConfig = thinking;
        else
            delete generation.thinkingConfig;
        result.generationConfig = generation;
    }
}
// A budgeting estimate, not a provider tokenizer. Image token costs depend on
// the model and dimensions; base64 byte counts are not text token counts.
const ESTIMATED_IMAGE_TOKENS = 1024;
function isImageAttachment(field, attachment) {
    return ((typeof attachment.mimeType === 'string' && /^image\//i.test(attachment.mimeType.trim())) ||
        (field === 'fileData' && typeof attachment.fileUri === 'string' && /^data:image\//i.test(attachment.fileUri)));
}
const NON_WIRE_FIELDS = ['model', 'modelId', 'model_id', 'stream', 'sessionId', 'conversationId'];
const FORMAT_STRIPPED_FIELDS = ['labels', 'cachedContent', 'safetySettings'];
const OUTPUT_CONTROL_FIELDS = new Set([
    'stream',
    'max_output_tokens',
    'max_tokens',
    'max_completion_tokens',
    'reasoning',
    'reasoning_effort',
    'thinking',
    'thinkingConfig',
    'thinking_budget',
    'output_config',
]);
/** Token weight for a wire string: ASCII averages ~3.5 B/token, CJK/Unicode ~2 B/token. */
function estimateWireString(value) {
    if (typeof value !== 'string' || !value.length)
        return 0;
    let asciiBytes = 0;
    let nonAsciiBytes = 0;
    for (const ch of value) {
        const cp = ch.codePointAt(0);
        if (cp <= 0x7f)
            asciiBytes += 1;
        else
            nonAsciiBytes += cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    }
    return asciiBytes / 3.5 + nonAsciiBytes / 2;
}
function estimateWireValue(value) {
    if (typeof value === 'string')
        return estimateWireString(value);
    if (Array.isArray(value)) {
        let total = 0;
        for (const item of value)
            total += estimateWireValue(item);
        return total;
    }
    if (value && typeof value === 'object') {
        let total = 0;
        for (const [key, item] of Object.entries(value)) {
            total += estimateWireString(key) + estimateWireValue(item);
        }
        return total;
    }
    return 0;
}
/**
 * Blank every image payload on a copy of the part and report how many were found.
 * Tool media is nested in `functionResponse.parts`, so this must recurse; otherwise
 * a base64 screenshot inside a tool result would be billed as raw text.
 */
function estimatePart(part, format) {
    let images = 0;
    let estimatedPart = part;
    const clonePart = () => {
        if (estimatedPart === part)
            estimatedPart = { ...part };
    };
    if (format === 'openai-responses' || format === 'openai' || format === 'anthropic') {
        if ('thoughtSignature' in estimatedPart) {
            clonePart();
            delete estimatedPart.thoughtSignature;
        }
    }
    else if (format === 'google' && (0, responses_1.isProviderReplaySignature)(estimatedPart.thoughtSignature)) {
        clonePart();
        delete estimatedPart.thoughtSignature;
        // A signature-only streaming part becomes empty after its foreign token is removed.
        if (!(typeof estimatedPart.text === 'string' && estimatedPart.text.length > 0) &&
            Object.keys(estimatedPart).every((key) => key === 'text' || key === 'thought'))
            return { part: undefined, images: 0 };
    }
    for (const field of ['inlineData', 'fileData']) {
        const attachment = estimatedPart[field];
        if (!attachment || typeof attachment !== 'object')
            continue;
        if (!isImageAttachment(field, attachment)) {
            if (field === 'inlineData' && (format === 'openai-responses' || format === 'openai')) {
                clonePart();
                delete estimatedPart.inlineData;
                if (typeof estimatedPart.text !== 'string' || (format === 'openai' && !estimatedPart.text)) {
                    const mimeType = typeof attachment.mimeType === 'string' ? attachment.mimeType : '';
                    const length = typeof attachment.data === 'string' ? attachment.data.length : 0;
                    estimatedPart.text = `[Inline data: ${mimeType}, length: ${length} chars]`;
                }
            }
            continue;
        }
        images += 1;
        clonePart();
        estimatedPart = {
            ...estimatedPart,
            [field]: { ...attachment, [field === 'inlineData' ? 'data' : 'fileUri']: '' },
        };
    }
    const response = estimatedPart.functionResponse;
    if (response && typeof response === 'object' && Array.isArray(response.parts)) {
        const nested = response.parts.flatMap((nestedPart) => {
            if (format === 'openai-responses' &&
                nestedPart &&
                typeof nestedPart === 'object' &&
                !Array.isArray(nestedPart) &&
                nestedPart.thought)
                return [];
            if (format && (!nestedPart || typeof nestedPart !== 'object' || Array.isArray(nestedPart)))
                return [];
            const estimate = estimatePart((nestedPart || {}), format);
            images += estimate.images;
            return estimate.part === undefined ? [] : [estimate.part];
        });
        clonePart();
        estimatedPart = { ...estimatedPart, functionResponse: { ...response, parts: nested } };
    }
    return { part: estimatedPart, images };
}
function estimateContextTokens(body, options) {
    if (options?.estimatePayload) {
        const payload = options.estimatePayload(body);
        let imageTokens = 0;
        const countPart = (part) => {
            if (!part || typeof part !== 'object' || Array.isArray(part))
                return 0;
            const record = part;
            if (record.type === 'input_image') {
                imageTokens += ESTIMATED_IMAGE_TOKENS;
                return 0;
            }
            return estimateWireValue(record);
        };
        const countItem = (item) => {
            if (!item || typeof item !== 'object' || Array.isArray(item))
                return 24;
            const record = item;
            if (!Array.isArray(record.content))
                return 24 + estimateWireValue(record);
            let total = 24;
            for (const part of record.content)
                total += countPart(part);
            for (const [key, value] of Object.entries(record)) {
                if (key === 'content')
                    continue;
                total += estimateWireString(key) + estimateWireValue(value);
            }
            return total;
        };
        let tokens = 0;
        for (const [key, value] of Object.entries(payload)) {
            if (OUTPUT_CONTROL_FIELDS.has(key))
                continue;
            if (key === 'instructions') {
                if (typeof value === 'string' && value.length)
                    tokens += 16 + estimateWireString(value);
            }
            else if (key === 'input') {
                if (Array.isArray(value))
                    for (const item of value)
                        tokens += countItem(item);
                else
                    tokens += estimateWireValue(value);
            }
            else if (key === 'tools') {
                if (Array.isArray(value) && value.length)
                    tokens += 64 + estimateWireValue(value);
            }
            else {
                tokens += estimateWireString(key) + estimateWireValue(value);
            }
        }
        return Math.ceil(1.02 * tokens) + imageTokens;
    }
    const format = options?.format;
    if (!format) {
        let imageTokens = 0;
        const estimatedBody = {
            ...body,
            contents: body.contents?.map((content) => ({
                ...content,
                parts: content.parts?.map((part) => {
                    const estimate = estimatePart(part);
                    imageTokens += estimate.images * ESTIMATED_IMAGE_TOKENS;
                    return estimate.part;
                }),
            })),
        };
        return Math.ceil(Buffer.byteLength(JSON.stringify(estimatedBody), 'utf8') / 3) + imageTokens;
    }
    let imageTokens = 0;
    const replayedResponses = new Set();
    const estimatedBody = { ...body };
    for (const field of NON_WIRE_FIELDS)
        delete estimatedBody[field];
    if (format !== 'google')
        for (const field of FORMAT_STRIPPED_FIELDS)
            delete estimatedBody[field];
    const estimateTypedPart = (raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw))
            return undefined;
        const estimate = estimatePart(raw, format);
        imageTokens += estimate.images * ESTIMATED_IMAGE_TOKENS;
        return estimate.part;
    };
    const instruction = body.systemInstruction;
    if (instruction && typeof instruction === 'object' && !Array.isArray(instruction)) {
        const instructionRecord = instruction;
        if (Array.isArray(instructionRecord.parts)) {
            const estimatedParts = [];
            for (const raw of instructionRecord.parts) {
                if (format === 'openai-responses') {
                    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
                        continue;
                    if (raw.thought)
                        continue;
                }
                const part = estimateTypedPart(raw);
                if (part !== undefined)
                    estimatedParts.push(part);
            }
            estimatedBody.systemInstruction = { ...instructionRecord, parts: estimatedParts };
        }
    }
    if (Array.isArray(body.contents)) {
        const estimatedContents = [];
        for (const rawContent of body.contents) {
            if (!rawContent || typeof rawContent !== 'object' || Array.isArray(rawContent)) {
                estimatedContents.push({ raw: rawContent });
                continue;
            }
            const content = rawContent;
            const parts = Array.isArray(content.parts) ? content.parts : undefined;
            if (!parts) {
                estimatedContents.push({ ...content });
                continue;
            }
            const hasResults = parts.some((p) => p &&
                typeof p === 'object' &&
                !Array.isArray(p) &&
                p.functionResponse !== undefined);
            const estimatedParts = [];
            const estimatePartWithoutThought = (record) => {
                const copy = { ...record };
                delete copy.text;
                delete copy.thought;
                delete copy.thoughtSignature;
                const estimate = estimatePart(copy, format);
                imageTokens += estimate.images * ESTIMATED_IMAGE_TOKENS;
                if (estimate.part !== undefined)
                    estimatedParts.push(estimate.part);
            };
            if (format === 'openai-responses') {
                const role = content.role === 'model'
                    ? 'assistant'
                    : (typeof content.role === 'string' ? content.role : '') || 'user';
                if (role === 'system' || role === 'developer') {
                    for (const raw of parts) {
                        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.thought)
                            continue;
                        const part = estimateTypedPart(raw);
                        if (part !== undefined)
                            estimatedParts.push(part);
                    }
                }
                else if (hasResults) {
                    for (const raw of parts) {
                        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                            const record = raw;
                            if (record.thought) {
                                if (record.functionResponse !== undefined)
                                    estimatePartWithoutThought(record);
                                continue;
                            }
                        }
                        const part = estimateTypedPart(raw);
                        if (part !== undefined)
                            estimatedParts.push(part);
                    }
                }
                else if (role === 'assistant') {
                    for (const raw of parts) {
                        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.thought) {
                            const signature = raw.thoughtSignature;
                            const native = (0, responses_1.decodeResponsesReplayReasoning)(signature, options?.modelName);
                            if (native && typeof signature === 'string' && !replayedResponses.has(signature)) {
                                replayedResponses.add(signature);
                                estimatedParts.push(native);
                            }
                            continue;
                        }
                        const part = estimateTypedPart(raw);
                        if (part !== undefined)
                            estimatedParts.push(part);
                    }
                }
                else {
                    for (const raw of parts) {
                        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.thought)
                            continue;
                        const part = estimateTypedPart(raw);
                        if (part !== undefined)
                            estimatedParts.push(part);
                    }
                }
            }
            else if (format === 'openai' || format === 'anthropic') {
                for (const raw of parts) {
                    if (hasResults &&
                        raw &&
                        typeof raw === 'object' &&
                        !Array.isArray(raw) &&
                        raw.thought) {
                        const record = raw;
                        if (record.functionResponse !== undefined)
                            estimatePartWithoutThought(record);
                        continue;
                    }
                    const part = estimateTypedPart(raw);
                    if (part !== undefined)
                        estimatedParts.push(part);
                }
            }
            else {
                for (const raw of parts) {
                    const part = estimateTypedPart(raw);
                    if (part !== undefined)
                        estimatedParts.push(part);
                }
            }
            if (estimatedParts.length === 0 && parts.length > 0)
                continue;
            estimatedContents.push({ ...content, parts: estimatedParts });
        }
        estimatedBody.contents = estimatedContents;
    }
    return Math.ceil(Buffer.byteLength(JSON.stringify(estimatedBody), 'utf8') / 3) + imageTokens;
}
/** Approximate input budget. Drop whole oldest turns, never half a tool exchange. */
function trimContext(body, contextWindow, maxOutputTokens = 0, options) {
    if (!contextWindow)
        return body;
    const budget = contextWindow - maxOutputTokens;
    const groups = [];
    for (const content of body.contents || []) {
        const startsTurn = content.role !== 'model' && !content.parts?.some((part) => part.functionResponse);
        if (!groups.length || startsTurn)
            groups.push([]);
        groups[groups.length - 1].push(content);
    }
    const result = { ...body, contents: groups.flat() };
    while (estimateContextTokens(result, options) > budget && groups.length > 1) {
        groups.shift();
        result.contents = groups.flat();
    }
    const estimatedInputTokens = estimateContextTokens(result, options);
    if (estimatedInputTokens > budget) {
        const advice = estimatedInputTokens <= contextWindow && maxOutputTokens > 0
            ? 'Reduce the maximum output token setting (maxTokens/maxOutputTokens) to leave more room for input, or shorten the input.'
            : 'Shorten the input or use a model with a larger supported context window; lowering the output limit alone cannot fit this input.';
        throw new Error('The latest turn (including tool calls/results), system instructions and tool definitions exceed the available input budget after removing older turns: ' +
            `estimated input tokens=${estimatedInputTokens}, available input tokens=${budget} ` +
            `(contextWindow=${contextWindow} minus reserved output tokens=${maxOutputTokens}), ` +
            `over budget by ${estimatedInputTokens - budget} tokens. ${advice} ` +
            'Token counts are local estimates; this request has not been sent to the upstream provider.');
    }
    return result;
}
function applyRequestOptions(payload, model, format, stream, compactionEffort) {
    const result = { ...payload };
    const reserved = new Set(['model', 'messages', 'input', 'instructions', 'contents', 'system', 'systemInstruction', 'tools', 'stream']);
    for (const [key, value] of Object.entries(model.extraBody || {})) {
        if (reserved.has(key))
            throw new Error(`extraBody cannot override ${key}`);
        result[key] = value;
    }
    if (format === 'google') {
        delete result.stream;
        const generation = { ...(result.generationConfig || {}) };
        if (model.maxOutputTokens !== undefined)
            generation.maxOutputTokens = model.maxOutputTokens;
        if (compactionEffort === undefined && model.thinkingBudget !== undefined)
            generation.thinkingConfig = { thinkingBudget: model.thinkingBudget };
        result.generationConfig = generation;
    }
    else {
        result.stream = stream;
        if (format === 'openai-responses') {
            delete result.max_tokens;
            delete result.max_completion_tokens;
            delete result.reasoning_effort;
            if (model.maxOutputTokens !== undefined)
                result.max_output_tokens = model.maxOutputTokens;
        }
        else if (model.maxOutputTokens !== undefined) {
            if (format === 'openai' && result.max_completion_tokens !== undefined)
                result.max_completion_tokens = model.maxOutputTokens;
            else
                result.max_tokens = model.maxOutputTokens;
        }
        if (compactionEffort === undefined && model.reasoningEffort !== undefined) {
            if (format === 'openai')
                result.reasoning_effort = model.reasoningEffort;
            else if (format === 'openai-responses')
                result.reasoning = {
                    ...(result.reasoning || {}), effort: model.reasoningEffort,
                };
        }
        if (compactionEffort === undefined && format === 'anthropic' && model.thinkingBudget !== undefined) {
            if (model.thinkingBudget === 0)
                result.thinking = { type: 'disabled' };
            else {
                if (model.thinkingBudget < 1024 || model.thinkingBudget >= Number(result.max_tokens)) {
                    throw new Error('Anthropic thinkingBudget must be at least 1024 and smaller than maxOutputTokens.');
                }
                result.thinking = { type: 'enabled', budget_tokens: model.thinkingBudget };
                delete result.temperature;
            }
        }
    }
    if (compactionEffort !== undefined)
        applyCompactionEffort(result, model, format, compactionEffort);
    // YAML selections already resolved a provider's exact wire value. It takes
    // precedence over legacy UI selectors and extraBody, including explicit omission.
    applyExplicitReasoningWire(result, model, format);
    return result;
}
function parseRetryAfter(value, now = Date.now()) {
    const raw = (Array.isArray(value) ? value[0] : value)?.trim();
    if (!raw)
        return 0;
    const delay = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - now;
    return Number.isFinite(delay) ? Math.max(0, Math.min(delay, 30000)) : 0;
}
//# sourceMappingURL=requestOptions.js.map