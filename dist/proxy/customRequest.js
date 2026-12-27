"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getProxyMetrics = getProxyMetrics;
exports.stopCustomRequests = stopCustomRequests;
exports.runCustomModelRequest = runCustomModelRequest;
const http = __importStar(require("http"));
const https = __importStar(require("https"));
const crypto_1 = require("crypto");
const string_decoder_1 = require("string_decoder");
const providers_1 = require("../providers");
const googleAccounts_1 = require("../googleAccounts");
const googlePoolPolicy_1 = require("../googlePoolPolicy");
const googleAccessErrors_1 = require("../googleAccessErrors");
const diagnostics_1 = require("../diagnostics");
const registry = __importStar(require("./registry"));
const circuitBreaker_1 = require("./circuitBreaker");
const requestOptions_1 = require("./requestOptions");
const shared_1 = require("./shared");
const utils_1 = require("./translators/utils");
const artifactMetadata_1 = require("./artifactMetadata");
const images_1 = require("./translators/images");
const modelUtils_1 = require("./modelUtils");
const subagentRouting_1 = require("./subagentRouting");
const subagentModels_1 = require("./subagentModels");
const googlePoolFailover_1 = require("./googlePoolFailover");
const reasoningReplay_1 = require("./reasoningReplay");
const responses_1 = require("./translators/responses");
const electron_log_1 = __importDefault(require("electron-log"));
const circuits = new circuitBreaker_1.CircuitBreaker();
const controllers = new Set();
/**
 * An executor turn carries the whole conversation plus tool schemas, and a provider can need minutes
 * before it streams the first token; the former 120 s attempt budget cut those turns mid-upload.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 600000;
const DEFAULT_IDLE_TIMEOUT_MS = 30000;
const counts = {
    requests: 0,
    active: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    upstreamAttempts: 0,
    retries: 0,
    fallbacks: 0,
    circuitSkips: 0,
    accountSwitches: 0,
};
function getProxyMetrics() {
    return { ...counts, circuits: circuits.snapshot() };
}
function stopCustomRequests() {
    for (const controller of controllers)
        controller.abort();
    reasoningReplay_1.reasoningReplayCache.clear();
}
class UpstreamError extends Error {
    constructor(message, status = 502, retryable = true, retryAfter = 0, googleRateLimit) {
        super(message);
        this.status = status;
        this.retryable = retryable;
        this.retryAfter = retryAfter;
        this.googleRateLimit = googleRateLimit;
    }
}
/** Bounded, redacted description of a transport or translation failure for the log and the pause text. */
function describeFailure(error) {
    const value = error;
    const code = typeof value?.code === 'string' && value.code.length > 0 ? `${value.code}: ` : '';
    const message = typeof value?.message === 'string' ? value.message : String(error);
    return `${code}${message}`
        .replace(/(sk-[A-Za-z0-9._-]{6,}|Bearer\s+[A-Za-z0-9._-]+)/g, '<redacted>')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .slice(0, 200);
}
function asUpstreamError(error) {
    if (error instanceof subagentRouting_1.SubagentRoutingError)
        return new UpstreamError(error.message, error.status, false);
    if (error instanceof googleAccounts_1.GoogleAccountError)
        return new UpstreamError(error.message, error.status, false);
    return error instanceof UpstreamError ? error : new UpstreamError('Upstream connection failed.');
}
function clearRequestState(key) {
    shared_1.activeStreamContexts.delete(key);
    shared_1.modelReasoningContent.delete(key);
    shared_1.modelToolCallIds.delete(key);
    for (const timestamps of Object.values(shared_1.stateTimestamps))
        timestamps.delete(key);
}
function envelope(value, cloud) {
    return cloud ? { response: value, traceId: '', metadata: {} } : value;
}
function validateToolArguments(value) {
    let parsed = value;
    try {
        if (typeof value === 'string')
            parsed = JSON.parse(value || '{}');
    }
    catch {
        throw new UpstreamError('Upstream returned incomplete tool arguments.', 502, false);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new UpstreamError('Upstream returned invalid tool arguments.', 502, false);
}
/** Read only a bounded error body for classification; never expose or persist its contents. */
async function boundedErrorBody(upstream) {
    const chunks = [];
    let size = 0;
    const limit = 16 * 1024;
    const timer = setTimeout(() => upstream.destroy(), 1000);
    timer.unref();
    try {
        for await (const chunk of upstream) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const bounded = bytes.subarray(0, limit - size);
            chunks.push(bounded);
            size += bounded.length;
            if (size >= limit)
                break;
        }
    }
    catch {
        // Diagnostics must not replace the original HTTP status on a broken response.
    }
    finally {
        clearTimeout(timer);
        upstream.destroy();
    }
    return Buffer.concat(chunks).toString('utf8').trim();
}
/** Keep a bounded raw upstream error body for local display while redacting credentials. */
function formatUpstreamErrorBody(body, maxLength = 2000, secrets = []) {
    let text = body.replace(/(sk-[A-Za-z0-9._-]{6,}|Bearer\s+[A-Za-z0-9._-]+)/gi, '<redacted>');
    for (const secret of secrets) {
        if (typeof secret === 'string' && secret.length >= 6) {
            text = text.split(secret).join('<redacted>');
        }
    }
    return text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}
/** Classify a genuine upstream context-limit rejection without exposing provider text. */
function contextLimitErrorHint(body) {
    let message = body;
    if (message.startsWith('{') || message.startsWith('[')) {
        try {
            const data = JSON.parse(message);
            message = [
                typeof data?.error === 'object' ? data.error?.message : undefined,
                typeof data?.error === 'object' ? data.error?.type : undefined,
                typeof data?.error === 'object' ? data.error?.code : undefined,
                data?.message,
                ...(Array.isArray(data?.errors) ? data.errors.map((item) => item?.message) : []),
            ]
                .filter((value) => typeof value === 'string')
                .join('\n');
        }
        catch {
            // Keep raw text for non-JSON error bodies.
        }
    }
    const contextLimit = /context[_ ]length[_ ]exceeded|context[_ ]length|context window|context_window|too many (?:input )?tokens|prompt (?:is too long|tokens? exceed|length exceed)|input (?:is too long|tokens? exceed)|maximum number of tokens|max model length|max_(?:input_)?tokens.*(?:exceed|limit|maximum)|(?:exceed|over).*max_(?:input_)?tokens/i.test(message);
    return contextLimit
        ? ' Upstream context limit reached. Compact this conversation in Antigravity, start a new conversation, or lower the configured output-token reserve.'
        : '';
}
/** Classify an upstream image-modality rejection without exposing provider text. */
function imageInputErrorHint(body) {
    let message = body;
    if (message.startsWith('{') || message.startsWith('[')) {
        try {
            const data = JSON.parse(message);
            message = [
                typeof data?.error === 'object' ? data.error?.message : undefined,
                typeof data?.error === 'object' ? data.error?.type : undefined,
                typeof data?.error === 'object' ? data.error?.code : undefined,
                data?.message,
                data?.code,
                ...(Array.isArray(data?.errors) ? data.errors.flatMap((item) => [item?.message, item?.code]) : []),
            ]
                .filter((value) => typeof value === 'string')
                .join('\n');
        }
        catch {
            // Keep raw text for non-JSON error bodies.
        }
    }
    const imageUnsupported = /unsupported[_ ]input[_ ]modality|does not support image|\bimage(?:[_ ]url|[_ ]inputs?|[_ ]content|[_ ]attachments?)?\b[^.\n]{0,40}\b(?:not supported|unsupported|not allowed)\b|\b(?:not supported|unsupported)\b[^.\n]{0,40}\bimage(?:s|[_ ]url|[_ ]inputs?)?\b|no endpoints found that support image|input_image[^.\n]{0,40}(?:not supported|unsupported|not allowed)/i.test(message);
    return imageUnsupported
        ? ' Upstream rejected image input: this model or endpoint does not accept images. Choose a model with image input enabled, or start a new conversation without image attachments.'
        : '';
}
/** Classify schema errors without returning provider text, credentials or echoed prompts. */
function toolSchemaErrorHint(body) {
    let message = body;
    if (message.startsWith('{') || message.startsWith('[')) {
        try {
            const data = JSON.parse(message);
            message = [
                data?.message,
                data?.error?.message,
                ...(Array.isArray(data?.errors) ? data.errors.map((item) => item?.message) : []),
            ]
                .filter((value) => typeof value === 'string')
                .join('\n');
        }
        catch {
            return '';
        }
    }
    if (!/\b(?:schema|parameters)\b/i.test(message) || !/\b(?:invalid|rejected|not of type|must be)\b/i.test(message))
        return '';
    const bounds = [
        'minLength',
        'maxLength',
        'minItems',
        'maxItems',
        'minProperties',
        'maxProperties',
        'minContains',
        'maxContains',
    ].filter((keyword) => new RegExp(`\\b${keyword}\\b`).test(message));
    return bounds.length
        ? ` Tool schema rejected; check non-negative integer constraints (${bounds.join(', ')}).`
        : ' Tool schema rejected; check the declared parameter types and constraints.';
}
function delay(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new Error('Cancelled'));
            return;
        }
        const abort = () => {
            clearTimeout(timer);
            reject(new Error('Cancelled'));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', abort);
            resolve();
        }, ms);
        signal.addEventListener('abort', abort, { once: true });
    });
}
function waitForDrain(res) {
    if (!res.writableNeedDrain)
        return Promise.resolve();
    return new Promise((resolve, reject) => {
        const drain = () => {
            res.removeListener('close', closed);
            resolve();
        };
        const closed = () => {
            res.removeListener('drain', drain);
            reject(new Error('Cancelled'));
        };
        res.once('drain', drain);
        res.once('close', closed);
    });
}
/** Retry only the selected model, and never replay after any model output was received. */
async function runCustomModelRequest(res, primary, originalBody, isStream, allModels, cloudEnvelope = true, kind = 'request', requestType) {
    // A keyless provider dispatch only ever becomes an opaque 401 upstream, so surface it once here.
    if (!primary.apiKey && !primary.allowUnauthorized && !primary.rawUrl
        && !(primary.googleAccounts && primary.googleAccounts.length))
        process.stderr.write(`[Proxy] Provider dispatch without credentials: ${primary.name} provider=${primary.providerRecordId}\n`);
    const resolveSubagent = (selector) => (0, subagentModels_1.resolveConfiguredSubagentModel)(allModels, selector)?.name;
    let prepared;
    try {
        prepared = subagentRouting_1.subagentRouting.prepareRequest(originalBody, resolveSubagent, primary.name);
        originalBody = prepared.body;
        if (prepared.modelName)
            primary = (0, subagentModels_1.resolveConfiguredSubagentModel)(allModels, prepared.modelName);
    }
    catch (error) {
        res.writeHead(error instanceof subagentRouting_1.SubagentRoutingError ? error.status : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            error: { message: error instanceof subagentRouting_1.SubagentRoutingError ? error.message : 'Invalid subagent routing request.' },
        }));
        return;
    }
    // Resolve once before translating; retries preserve the selected model's choice.
    const compactionRequest = (0, requestOptions_1.isAntigravityCompactionRequest)(originalBody);
    const compactionEffort = compactionRequest ? primary.compactionReasoningEffort : undefined;
    const checkpointRequest = compactionRequest || (typeof requestType === 'string' && requestType.toLowerCase() === 'checkpoint');
    const toolSchemas = (0, utils_1.collectToolSchemas)(originalBody);
    const artifactContext = (0, artifactMetadata_1.collectArtifactContext)(originalBody, toolSchemas);
    const controller = new AbortController();
    const { signal } = controller;
    const requestId = (0, crypto_1.randomUUID)();
    const startedAt = Date.now();
    let requestBytes = 0;
    try {
        requestBytes = Buffer.byteLength(JSON.stringify(originalBody));
    }
    catch {
        requestBytes = 0;
    }
    let emittedParts = 0;
    let notedCheckpointImageGuard = false;
    /** Cleared by the first forwarded part: from then on only the idle timeout may end the attempt. */
    let responseStartTimer;
    controllers.add(controller);
    counts.requests += 1;
    counts.active += 1;
    const onClose = () => {
        if (!res.writableEnded)
            controller.abort();
    };
    res.once('close', onClose);
    let completed = false;
    let upstreamOutput = false;
    const deadline = Date.now() + (primary.retryBudgetMs ?? Math.max(primary.timeout ?? DEFAULT_REQUEST_TIMEOUT_MS, 120000));
    let failure = new UpstreamError('No configured model is currently available.', 503);
    let effectiveModel = primary;
    let failedAttempts = 0;
    let lastReason = '';
    const diagnostic = (0, diagnostics_1.beginDiagnosticRequest)({
        model: primary.name,
        provider: primary.provider,
        stream: isStream,
        kind,
    });
    const writeCandidate = (candidate) => {
        if (signal.aborted || res.destroyed)
            throw new Error('Cancelled');
        prepared.context.modelName = effectiveModel.name;
        const routed = subagentRouting_1.subagentRouting.rewriteCandidate(candidate, prepared.context, resolveSubagent);
        const usageMetadata = routed.usageMetadata;
        const emittedCandidate = { ...routed };
        delete emittedCandidate.usageMetadata;
        const response = {
            candidates: [emittedCandidate],
            ...(usageMetadata ? { usageMetadata } : {}),
        };
        if (!res.headersSent)
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'X-Accel-Buffering': 'no',
            });
        res.write(`data: ${JSON.stringify(envelope(response, cloudEnvelope))}\n\n`);
        emittedParts += 1;
        if (responseStartTimer) {
            clearTimeout(responseStartTimer);
            responseStartTimer = undefined;
        }
    };
    try {
        const model = primary;
        selectedModel: {
            if (signal.aborted)
                break selectedModel;
            if (Date.now() >= deadline) {
                failure = new UpstreamError('Request retry budget exhausted.', 504, false);
                break selectedModel;
            }
            // Include transport configuration so editing a broken endpoint does not retain its open circuit.
            const circuitKey = JSON.stringify([model.name, model.apiUrl, model.apiFormat || model.provider]);
            if (!circuits.acquire(circuitKey, model.circuitBreaker)) {
                counts.circuitSkips += 1;
                // While paused the model is configured and reachable; say so instead of implying a missing model.
                const blocked = circuits.block(circuitKey, model.circuitBreaker);
                const seconds = Math.max(1, Math.ceil((blocked?.retryInMs ?? 0) / 1000));
                failure = new UpstreamError(`Model "${model.displayName || model.name}" is paused after ${blocked?.failures ?? 0} failed upstream request${(blocked?.failures ?? 0) === 1 ? '' : 's'}${blocked?.reason ? ` (last: ${blocked.reason})` : ''}; retry in ${seconds}s.`, 503, true, seconds * 1000);
                break selectedModel;
            }
            let modelFailed = false;
            const retries = kind === 'generation-test' ? 0 : Math.min(5, Math.max(0, model.maxRetries ?? 3));
            const cloudCode = model.provider === 'google-cloudcode';
            const opencode = !cloudCode && (0, providers_1.isOpencodeEndpoint)(model.apiUrl, model.provider);
            const accountCount = cloudCode && kind !== 'generation-test'
                ? (model.googleAccounts || []).filter((account) => account.enabled !== false).length
                : 0;
            const attemptsAllowed = retries + Math.max(0, accountCount - 1);
            for (let attempt = 0; attempt <= attemptsAllowed; attempt++) {
                const stateKey = (0, crypto_1.randomUUID)();
                let replayReasoning = '';
                const replayCalls = [];
                let replayOverflow = false;
                const observeCandidate = (candidate) => {
                    const parts = candidate?.content?.parts;
                    for (const part of parts || []) {
                        if (replayOverflow)
                            break;
                        if (part.thought === true && typeof part.text === 'string')
                            replayReasoning += part.text;
                        if (part.functionCall)
                            replayCalls.push(part);
                        if (replayReasoning.length > 256 * 1024 || replayCalls.length > 128) {
                            replayOverflow = true;
                            replayReasoning = '';
                            replayCalls.length = 0;
                        }
                    }
                };
                let request;
                let attemptTimeout;
                let accountLease;
                let headerLatencyMs;
                const abort = () => request?.destroy(new Error('Cancelled'));
                try {
                    if (signal.aborted)
                        break;
                    const remaining = deadline - Date.now();
                    if (remaining <= 0)
                        throw new UpstreamError('Request retry budget exhausted.', 504, false);
                    effectiveModel = model;
                    diagnostic.resetUsage();
                    const format = (0, providers_1.resolveApiFormat)(model.provider, model.apiFormat);
                    const externalName = model.externalModelName || model.name.replace(/^models\//, '');
                    if (cloudCode) {
                        const identity = originalBody.sessionId || originalBody.conversationId;
                        accountLease = await (0, googleAccounts_1.acquireGoogleAccount)(model.name, model.googleAccounts || [], model.googlePool, typeof identity === 'string' ? identity : undefined, externalName.replace(/^models\//, ''), model.apiUrl);
                        if (signal.aborted)
                            break;
                    }
                    let payload;
                    let url;
                    let headers;
                    try {
                        const outputBudget = model.maxOutputTokens ??
                            Number(originalBody.generationConfig?.maxOutputTokens ||
                                (model.contextWindow ? Math.min(4000, Math.max(1, Math.floor(model.contextWindow / 4))) : 0));
                        const effectiveModel = outputBudget ? { ...model, maxOutputTokens: outputBudget } : model;
                        // The IDE can omit thought parts when replaying completed tool calls.
                        // Recover only this conversation/provider's matching turn before translating.
                        const history = format === 'openai' ? reasoningReplay_1.reasoningReplayCache.restore(originalBody, model) : originalBody;
                        // Each attempt uses the selected model's prompt, added before translating.
                        const prompted = (0, requestOptions_1.appendModelSystemPrompt)(history, model.systemPrompt);
                        // A text-only provider fails the whole request when it receives an image,
                        // so strip tool-result media the model cannot use before translating.
                        // Automatic checkpoint/summarization requests also replay historical user
                        // attachments; replace those with placeholder text for text-only models so
                        // compaction is not blocked by images the user cannot remove from history.
                        // Google's native format already carried nested tool media, so it keeps
                        // its bytes to stay identical to the pre-fix behaviour outside checkpoints.
                        const supportsImages = (0, modelUtils_1.detectModelCapabilities)(model).supportsImages;
                        const toolGuarded = format === 'google' && !(checkpointRequest && !supportsImages)
                            ? prompted
                            : (0, images_1.omitUnsupportedToolImages)(prompted, supportsImages);
                        const guardedBody = checkpointRequest && !supportsImages
                            ? (0, images_1.omitUnsupportedUserImages)(toolGuarded, supportsImages)
                            : toolGuarded;
                        if (checkpointRequest && !supportsImages && guardedBody !== prompted && !notedCheckpointImageGuard) {
                            notedCheckpointImageGuard = true;
                            electron_log_1.default.info(`[Proxy] Checkpoint request for text-only model ${effectiveModel.displayName || effectiveModel.name}: omitted unsupported images with placeholder text.`);
                        }
                        // Context compaction belongs to Antigravity and the upstream provider:
                        // the proxy forwards the full guarded history without estimating, trimming
                        // or locally rejecting it based on token budget guesses.
                        payload = (0, requestOptions_1.applyRequestOptions)(registry.translateRequest(model.provider, guardedBody, externalName, format, stateKey), effectiveModel, format, isStream, compactionEffort);
                        const target = cloudCode || model.rawUrl
                            ? model.apiUrl
                            : registry.getProviderUrl(model.apiUrl, externalName, isStream, registry.getTranslator(model.provider, format));
                        url = new URL(target);
                        if (!['http:', 'https:'].includes(url.protocol))
                            throw new Error('Unsupported endpoint protocol');
                        headers = registry.getProviderHeaders(model.provider, cloudCode ? '' : model.apiKey, format, model.apiUrl);
                        if (accountLease) {
                            url = new URL((0, googleAccounts_1.googleAccountEndpoint)(accountLease.account, model.apiUrl));
                            if (accountLease.account.authMode === 'antigravity' && !accountLease.account.project)
                                throw new Error('Prepare this Antigravity account in the model manager before generating a response');
                            url.pathname = `/v1internal:${isStream ? 'streamGenerateContent' : 'generateContent'}`;
                            url.search = isStream ? '?alt=sse' : '';
                            headers.Authorization = `Bearer ${accountLease.account.accessToken}`;
                            headers['User-Agent'] = googleAccounts_1.GOOGLE_CLOUD_CODE_USER_AGENT;
                            const project = accountLease.account.project || model.googleProject;
                            payload = { model: externalName, ...(project ? { project } : {}), request: payload };
                        }
                        if (opencode) {
                            const identity = originalBody.sessionId || originalBody.conversationId;
                            // Preserve conversation affinity without putting arbitrary Unicode or control characters in a header.
                            headers['x-opencode-session'] =
                                typeof identity === 'string' && identity.trim()
                                    ? (0, crypto_1.createHash)('sha256').update(identity).digest('hex')
                                    : requestId;
                        }
                        if (model.gateway) {
                            const identity = originalBody.conversationId || originalBody.sessionId;
                            if (typeof identity === 'string' && identity.trim()) {
                                // Stable across turns and safe as a header, even when callers use Unicode/control characters.
                                headers['x-antigravity-conversation-id'] = (0, crypto_1.createHash)('sha256').update(identity).digest('hex');
                            }
                        }
                        for (const [key, value] of Object.entries(model.customHeaders || {})) {
                            if (/^(host|content-length|connection|transfer-encoding)$/i.test(key))
                                throw new Error('Reserved HTTP header');
                            if (cloudCode && /^authorization$/i.test(key))
                                throw new Error('Google pool authorization comes from the selected account');
                            http.validateHeaderName(key);
                            http.validateHeaderValue(key, value);
                            headers[key] = value;
                        }
                    }
                    catch (error) {
                        throw new UpstreamError(`Invalid model configuration: ${error.message}`, 400, false);
                    }
                    counts.upstreamAttempts += 1;
                    const upstreamStartedAt = Date.now();
                    const upstream = await new Promise((resolve, reject) => {
                        request = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', headers, rejectUnauthorized: !model.allowUnauthorized }, resolve);
                        request.once('error', reject);
                        request.setTimeout(model.idleTimeout ?? DEFAULT_IDLE_TIMEOUT_MS, () => {
                            attemptTimeout = new UpstreamError('Upstream idle timeout.', 504);
                            request?.destroy(attemptTimeout);
                        });
                        // A generation that is streaming is making progress: only the idle timeout may end it.
                        // This budget therefore measures the wait for the first produced part, not the whole turn.
                        const startBudget = Math.min(model.timeout ?? DEFAULT_REQUEST_TIMEOUT_MS, remaining);
                        responseStartTimer = setTimeout(() => {
                            if (upstreamOutput || signal.aborted)
                                return;
                            attemptTimeout = new UpstreamError(`Upstream produced no output within ${Math.max(1, Math.round(startBudget / 1000))}s.`, 504);
                            request?.destroy(attemptTimeout);
                        }, startBudget);
                        signal.addEventListener('abort', abort, { once: true });
                        request.end(JSON.stringify(payload));
                    });
                    headerLatencyMs = Date.now() - upstreamStartedAt;
                    const status = upstream.statusCode || 502;
                    if (status < 200 || status >= 300) {
                        const errorBody = !cloudCode ||
                            status === 400 ||
                            status === 422 ||
                            (cloudCode && [403, 429].includes(status)) ||
                            (opencode && [401, 403].includes(status))
                            ? await boundedErrorBody(upstream)
                            : '';
                        // Provider-side failures are otherwise opaque to the user; keep a bounded, redacted copy.
                        const redactedSecrets = [
                            model.apiKey,
                            ...Object.entries(model.customHeaders || {})
                                .filter(([key]) => /auth|key|token|secret/i.test(key))
                                .map(([, value]) => value),
                        ];
                        const upstreamErrorDetail = !cloudCode && errorBody ? formatUpstreamErrorBody(errorBody, 2000, redactedSecrets) : '';
                        if (!cloudCode && errorBody)
                            electron_log_1.default.warn(`[Proxy] Provider ${status} response at ${new Date().toISOString()} (${model.name}): ${formatUpstreamErrorBody(errorBody, 400, redactedSecrets)}`);
                        const decision = cloudCode && (0, googlePoolFailover_1.isGoogleQuotaFailure)(status, errorBody)
                            ? (0, googlePoolPolicy_1.classifyGoogleRateLimit)(errorBody, upstream.headers['retry-after'])
                            : undefined;
                        const retryAfter = decision?.retryAfterMs ?? (0, requestOptions_1.parseRetryAfter)(upstream.headers['retry-after']);
                        const schemaHint = status === 400 || status === 422 ? toolSchemaErrorHint(errorBody) : '';
                        const imageHint = status === 400 || status === 422 ? imageInputErrorHint(errorBody) : '';
                        const contextHint = status === 400 || status === 413 || status === 422 ? contextLimitErrorHint(errorBody) : '';
                        upstream.destroy();
                        throw new UpstreamError(`${cloudCode
                            ? decision && status === 403
                                ? 'Google Cloud Code reported a rate or quota limit (HTTP 403). Respect the provider retry/reset delay; signing in again does not increase quota.'
                                : (0, googleAccessErrors_1.describeGoogleAccessError)(status).message
                            : opencode && [401, 403].includes(status)
                                ? (0, providers_1.describeOpencodeAccessError)(status, errorBody)
                                : upstreamErrorDetail
                                    ? `Upstream returned HTTP ${status}: ${upstreamErrorDetail}`
                                    : `Upstream returned HTTP ${status}.`}${schemaHint}${imageHint}${contextHint}`, status, !!decision || status === 408 || status === 429 || status >= 500, retryAfter, decision);
                    }
                    if (isStream && String(upstream.headers['content-type']).includes('text/event-stream')) {
                        const decoder = new string_decoder_1.StringDecoder('utf8');
                        let buffer = '';
                        let dataLines = [];
                        let eventName = '';
                        let emitted = false;
                        let finalReason = false;
                        let terminal = false;
                        const event = () => {
                            const data = dataLines.join('\n');
                            dataLines = [];
                            const namedType = eventName;
                            eventName = '';
                            if (!data)
                                return;
                            let chunk;
                            if (data.trim() === '[DONE]') {
                                terminal = true;
                                // Some compatible endpoints omit finish_reason. Flush remaining
                                // text/tools through validation, but never replay a finalized context.
                                if (format !== 'openai' || !shared_1.activeStreamContexts.has(stateKey))
                                    return;
                                chunk = { choices: [{ delta: {}, finish_reason: 'stop' }] };
                            }
                            else {
                                try {
                                    chunk = JSON.parse(data);
                                }
                                catch {
                                    throw new UpstreamError('Upstream sent malformed SSE JSON.');
                                }
                                if (format === 'openai-responses' && namedType && !chunk.type)
                                    chunk.type = namedType;
                            }
                            if (chunk.error || chunk.type === 'error')
                                throw new UpstreamError('Upstream reported a stream error.');
                            if (cloudCode && chunk.response)
                                chunk = chunk.response;
                            if (format !== 'openai-responses')
                                diagnostic.observe(chunk, format);
                            const delta = chunk.choices?.[0]?.delta;
                            if (delta?.content ||
                                delta?.reasoning_content ||
                                delta?.reasoning ||
                                delta?.tool_calls?.length ||
                                chunk.content_block?.type === 'tool_use' ||
                                chunk.delta?.text ||
                                chunk.delta?.thinking ||
                                chunk.delta?.partial_json ||
                                chunk.candidates?.[0]?.content?.parts?.length ||
                                (format === 'openai-responses' &&
                                    /^response\.(?:output_text|reasoning|refusal|function_call_arguments)\.delta$/.test(chunk.type || '') &&
                                    typeof chunk.delta === 'string' &&
                                    chunk.delta.length > 0))
                                upstreamOutput = true;
                            if (chunk.type === 'message_stop' ||
                                chunk.choices?.[0]?.finish_reason ||
                                chunk.candidates?.[0]?.finishReason ||
                                (format === 'openai-responses' &&
                                    ['response.completed', 'response.incomplete', 'responses.done'].includes(chunk.type)))
                                terminal = true;
                            if ((chunk.type === 'message_delta' && chunk.delta?.stop_reason === 'tool_use') ||
                                chunk.choices?.[0]?.finish_reason) {
                                const pending = shared_1.activeStreamContexts.get(stateKey)?.toolCalls || {};
                                // Validate a copy including this event before the translator appends
                                // its fragments and consumes the state. Never append to live state twice.
                                const completed = new Map(Object.entries(pending).map(([index, tool]) => [index, tool.arguments]));
                                if (format === 'openai' && Array.isArray(delta?.tool_calls)) {
                                    for (const tool of delta.tool_calls) {
                                        const index = String(tool.index ?? 0);
                                        completed.set(index, (completed.get(index) || '') + (tool.function?.arguments || ''));
                                    }
                                }
                                for (const args of completed.values())
                                    validateToolArguments(args);
                            }
                            const mapped = registry.translateStreamChunk(model.provider, chunk, stateKey, format, stateKey, toolSchemas, artifactContext);
                            if (mapped) {
                                if (format === 'openai')
                                    observeCandidate(mapped);
                                if (format === 'openai-responses' && mapped.usageMetadata)
                                    diagnostic.observe({ usageMetadata: mapped.usageMetadata }, 'google');
                                if (mapped.content?.parts?.length) {
                                    emitted = true;
                                    upstreamOutput = true;
                                }
                                if (mapped.finishReason && mapped.finishReason !== 'OTHER')
                                    finalReason = true;
                                // A role-only or empty completion must not commit headers before output exists.
                                if (emitted)
                                    writeCandidate(mapped);
                            }
                        };
                        const drain = () => {
                            let index;
                            while ((index = buffer.indexOf('\n')) >= 0) {
                                const line = buffer.slice(0, index).replace(/\r$/, '');
                                buffer = buffer.slice(index + 1);
                                if (!line)
                                    event();
                                else if (line.startsWith('data:'))
                                    dataLines.push(line.slice(5).replace(/^ /, ''));
                                else if (line.startsWith('event:'))
                                    eventName = line.slice(6).trim();
                            }
                        };
                        for await (const bytes of upstream) {
                            if (signal.aborted)
                                throw new Error('Cancelled');
                            buffer += decoder.write(bytes);
                            if (buffer.length + dataLines.join('').length > 2 * 1024 * 1024)
                                throw new UpstreamError('Upstream SSE event is too large.', 502, false);
                            drain();
                            await waitForDrain(res);
                        }
                        buffer += decoder.end();
                        if (buffer)
                            buffer += '\n';
                        drain();
                        event();
                        if (!emitted)
                            throw new UpstreamError('Upstream returned an empty stream.');
                        if (!terminal)
                            throw new UpstreamError('Upstream stream ended before completion.', 502, false);
                        if (!finalReason)
                            writeCandidate({ content: { parts: [], role: 'model' }, finishReason: 'STOP', index: 0 });
                    }
                    else {
                        let size = 0;
                        const chunks = [];
                        for await (const bytes of upstream) {
                            size += bytes.length;
                            if (size > 20 * 1024 * 1024)
                                throw new UpstreamError('Upstream response exceeds 20 MB.', 502, false);
                            chunks.push(bytes);
                        }
                        let parsed;
                        try {
                            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                        }
                        catch {
                            throw new UpstreamError('Upstream returned invalid JSON.');
                        }
                        if (parsed.error)
                            throw new UpstreamError('Upstream returned an error response.');
                        if (cloudCode && parsed.response)
                            parsed = parsed.response;
                        if (format !== 'openai-responses')
                            diagnostic.observe(parsed, format);
                        if ((format === 'openai' && !parsed.choices?.[0]?.message) ||
                            (format === 'anthropic' && !Array.isArray(parsed.content)))
                            throw new UpstreamError('Upstream returned an invalid completion.');
                        if (parsed.choices?.[0]?.message?.tool_calls?.length) {
                            upstreamOutput = true;
                            for (const tool of parsed.choices[0].message.tool_calls)
                                validateToolArguments(tool.function?.arguments);
                        }
                        // Some compatible endpoints return a complete JSON response even when stream=true.
                        const mapped = registry.translateResponse(model.provider, parsed, stateKey, format, toolSchemas, artifactContext);
                        if (!mapped?.candidates?.length)
                            throw new UpstreamError('Upstream returned no candidates.');
                        if (format === 'openai')
                            for (const candidate of mapped.candidates)
                                observeCandidate(candidate);
                        if (format === 'openai-responses' && mapped.usageMetadata)
                            diagnostic.observe({ usageMetadata: mapped.usageMetadata }, 'google');
                        if (kind === 'generation-test' &&
                            !mapped.candidates.some((candidate) => {
                                const content = candidate
                                    ?.content;
                                return (Array.isArray(content?.parts) &&
                                    content.parts.some((part) => part?.thought !== true && typeof part?.text === 'string' && part.text.trim()));
                            })) {
                            // The short test can exhaust its output budget despite a healthy account.
                            // Record the accepted upstream response before the logical test failure.
                            accountLease?.release({ status, latencyMs: headerLatencyMs });
                            throw new UpstreamError('The provider did not return generated text. Check the model and test output budget.', 502, false, 0);
                        }
                        if (isStream) {
                            for (const candidate of mapped.candidates)
                                writeCandidate(candidate);
                        }
                        else {
                            prepared.context.modelName = effectiveModel.name;
                            const routed = subagentRouting_1.subagentRouting.rewriteResponse(mapped, prepared.context, resolveSubagent);
                            res.writeHead(200, { 'Content-Type': 'application/json' });
                            res.end(JSON.stringify(envelope(routed, cloudEnvelope)));
                        }
                    }
                    // Do not retain partial, failed, cancelled, or retried output. This cache
                    // outlives the per-attempt translator state, but never the proxy service.
                    if (format === 'openai' && !replayOverflow && !signal.aborted)
                        reasoningReplay_1.reasoningReplayCache.record(originalBody, model, [
                            { text: replayReasoning, thought: true },
                            ...replayCalls,
                        ]);
                    circuits.succeed(circuitKey);
                    completed = true;
                    accountLease?.release({ status, latencyMs: headerLatencyMs });
                    counts.succeeded += 1;
                    // One bounded line per finished generation: the proxy is otherwise invisible about
                    // whether a slow turn produced anything before the client gave up.
                    electron_log_1.default.info(`[Proxy] Generation finished: ${effectiveModel.displayName || effectiveModel.name} parts=${emittedParts} durationMs=${Date.now() - startedAt} bytes=${requestBytes} stream=${isStream}`);
                    res.end();
                    return;
                }
                catch (error) {
                    // Destroying a request whose response is already open surfaces as ECONNRESET "aborted";
                    // report the timer that actually ended the attempt instead of a connection reset.
                    failure = attemptTimeout ?? asUpstreamError(error);
                    failedAttempts += 1;
                    lastReason = attemptTimeout ? failure.message : describeFailure(error);
                    accountLease?.release({
                        status: failure.status,
                        retryAfterMs: failure.googleRateLimit
                            ? failure.googleRateLimit.retryAfterMs
                            : failure.retryAfter || undefined,
                        cooldownReason: failure.googleRateLimit?.reason,
                        cancelled: signal.aborted,
                    });
                    if (signal.aborted) {
                        circuits.cancel(circuitKey);
                        break;
                    }
                    if (res.headersSent || upstreamOutput) {
                        if (failure.status >= 500)
                            circuits.fail(circuitKey, model.circuitBreaker, lastReason || failure.message);
                        else
                            circuits.cancel(circuitKey);
                        break;
                    }
                    if (accountLease &&
                        attempt < accountCount - 1 &&
                        [401, 403, 408, 429, 500, 502, 503, 504].includes(failure.status)) {
                        counts.accountSwitches += 1;
                        continue;
                    }
                    if (failure.retryable && attempt < retries && Date.now() < deadline) {
                        counts.retries += 1;
                        // Tear down the old attempt before waiting; timeout and error cannot each schedule a retry.
                        request?.destroy();
                        if (responseStartTimer) {
                            clearTimeout(responseStartTimer);
                            responseStartTimer = undefined;
                        }
                        signal.removeEventListener('abort', abort);
                        await delay(Math.min(failure.retryAfter || 500 * 2 ** attempt, Math.max(1, deadline - Date.now())), signal);
                    }
                    else {
                        modelFailed = true;
                        break;
                    }
                }
                finally {
                    if (responseStartTimer) {
                        clearTimeout(responseStartTimer);
                        responseStartTimer = undefined;
                    }
                    signal.removeEventListener('abort', abort);
                    request?.destroy();
                    accountLease?.release();
                    (0, responses_1.cleanupResponsesStream)(stateKey, stateKey);
                    clearRequestState(stateKey);
                }
            }
            // A request-level rejection (4xx) repeats identically for the next caller, so it must not pause
            // the model; the same-model circuit only tracks outages a later request could outlive.
            if (modelFailed && failure.status >= 500)
                circuits.fail(circuitKey, model.circuitBreaker, lastReason || failure.message);
            else if (!completed)
                circuits.cancel(circuitKey);
        }
        if (!signal.aborted && !res.writableEnded && !res.destroyed) {
            // One bounded line per failed request: without it a transport reset is indistinguishable from
            // an empty model list, which is what made the earlier outage unattributable from the logs.
            if (!completed)
                electron_log_1.default.warn(`[Proxy] Upstream failure: ${effectiveModel.displayName || effectiveModel.name} status=${failure.status} attempts=${failedAttempts} retryable=${failure.retryable} elapsedMs=${Date.now() - startedAt} bytes=${requestBytes} parts=${emittedParts} reason=${lastReason || failure.message}`);
            const headers = { 'Content-Type': 'application/json' };
            if (failure.retryAfter > 0)
                headers['Retry-After'] = String(Math.max(1, Math.ceil(failure.retryAfter / 1000)));
            if (res.headersSent)
                res.write(`event: error\ndata: ${JSON.stringify({ error: { message: failure.message, code: failure.status } })}\n\n`);
            else {
                res.writeHead(failure.status, headers);
                res.write(JSON.stringify({ error: { message: failure.message } }));
            }
            res.end();
        }
    }
    catch {
        if (!signal.aborted && !res.writableEnded && !res.destroyed) {
            if (!res.headersSent)
                res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Model request failed.' } }));
        }
    }
    finally {
        res.removeListener('close', onClose);
        controllers.delete(controller);
        counts.active -= 1;
        diagnostic.finish({
            outcome: signal.aborted ? 'cancelled' : completed ? 'succeeded' : 'failed',
            status: signal.aborted ? undefined : completed ? 200 : failure.status,
            model: effectiveModel.name,
            provider: effectiveModel.provider,
        });
        if (!completed) {
            if (signal.aborted)
                counts.cancelled += 1;
            else
                counts.failed += 1;
        }
    }
}
//# sourceMappingURL=customRequest.js.map