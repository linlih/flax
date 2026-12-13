import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Library } from '@flax/core'
import { describe, expect, it } from 'vitest'
import type { AiEvent } from '../../shared/api'
import { AiError, anthropicProvider, openaiProvider, type Provider, type RunRequest } from './providers'
import { AiService, importConversationFiles, titleFor } from './service'
import { AiSettings, type Crypt } from './settings'
import { levelsFor, resolveEffort } from '../../shared/effort'

const fakeCrypt = (ok = true): Crypt => ({
  available: () => ok,
  encrypt: (t) => Buffer.from('enc:' + t),
  decrypt: (b) => b.toString().replace(/^enc:/, '')
})
const tmp = () => mkdtempSync(join(tmpdir(), 'paper-ai-'))
/** 对话存在数据库里：每个测试一个内存数据库 */
const convs = () => new Library(new DatabaseSync(':memory:')).conversations()

function sse(events: unknown[]): Response {
  const body = events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

function req(over: Partial<RunRequest> = {}): RunRequest & { got: string[] } {
  const got: string[] = []
  return { turns: [{ role: 'user', text: '方法是什么？' }], signal: new AbortController().signal, onText: (t) => got.push(t), got, ...over }
}

describe('settings', () => {
  it('stores each key encrypted and never in settings.json', () => {
    const dir = tmp()
    const s = new AiSettings(dir, fakeCrypt())
    expect(s.ready()).toBe(false)
    const id = s.saveService({ vendor: 'anthropic', baseUrl: '' }, 'test-key-123')
    expect(id).toBe('anthropic')
    expect(readFileSync(join(dir, 'keys', 'anthropic.bin'), 'utf8')).toBe('enc:test-key-123')
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).not.toContain('test-key-123')
    expect(new AiSettings(dir, fakeCrypt()).key('anthropic')).toBe('test-key-123')
    expect(s.ready()).toBe(false) // 还没选模型
    s.select({ service: 'anthropic', model: 'claude-opus-5-5' })
    expect(s.ready()).toBe(true)
    expect(s.connection()).toMatchObject({ config: { vendor: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '' }, key: 'test-key-123' })
    s.saveService({ id: 'anthropic', vendor: 'anthropic', baseUrl: '' }, null)
    expect(s.ready()).toBe(false)
  })

  it('refuses to save a key without the system keychain', () => {
    expect(() => new AiSettings(tmp(), fakeCrypt(false)).saveService({ vendor: 'anthropic', baseUrl: '' }, 'k')).toThrow(/钥匙串/)
  })

  it('holds several services at once; custom addresses need no key', () => {
    const s = new AiSettings(tmp(), fakeCrypt())
    s.saveService({ vendor: 'deepseek', baseUrl: '' }, 'ds-key')
    s.saveService({ vendor: 'anthropic', baseUrl: '' }, 'an-key')
    const local = s.saveService({ vendor: 'custom', name: '本机', baseUrl: 'http://localhost:8000/v1/' })
    const lab = s.saveService({ vendor: 'custom', name: '实验室', baseUrl: 'http://10.0.0.2/v1' })
    expect(local).toMatch(/^custom-/)
    expect(lab).not.toBe(local)
    expect(() => s.saveService({ vendor: 'deepseek', baseUrl: '' }, 'again')).toThrow(/加过/)
    expect(() => s.saveService({ vendor: 'custom', baseUrl: '' })).toThrow()
    expect(s.services().map((x) => [x.vendor, x.hasKey])).toEqual([['deepseek', true], ['anthropic', true], ['custom', false], ['custom', false]])
    expect(s.usable(local)).toBe(true)
    s.select({ service: local, model: 'qwen3:8b' })
    expect(s.connection()!.config).toEqual({ vendor: 'custom', provider: 'openai', model: 'qwen3:8b', baseUrl: 'http://localhost:8000/v1' })
    expect(s.key('deepseek')).toBe('ds-key')
    s.removeService(local)
    expect(s.selection()).toBeNull()
  })

  it('turns the old single setting into a service and keeps its model', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ config: { provider: 'openai', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1' } }))
    writeFileSync(join(dir, 'key.bin'), 'enc:old')
    const s = new AiSettings(dir, fakeCrypt())
    expect(s.services()).toEqual([{ id: 'deepseek', vendor: 'deepseek', name: '', baseUrl: '', hasKey: true }])
    expect(s.selection()).toEqual({ service: 'deepseek', model: 'deepseek-chat' })
    expect(s.key('deepseek')).toBe('old')
    expect(existsSync(join(dir, 'key.bin'))).toBe(false)
  })
})

describe('anthropic provider', () => {
  it('streams text and sends only the conversation, never the paper', async () => {
    let sent: { headers: Headers; body: Record<string, unknown> } | null = null
    const fetch = async (_: string | URL | Request, init?: RequestInit) => {
      sent = { headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) }
      return sse([
        { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '两种都存，' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '哪个对得上用哪个。' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 40 } },
        { type: 'message_stop' }
      ])
    }
    const p = anthropicProvider({ vendor: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '' }, 'test-key', fetch)
    const r = req()
    const out = await p.run(r)
    expect(out.text).toBe('两种都存，哪个对得上用哪个。')
    expect(r.got.join('')).toBe(out.text)
    expect(out.usage).toMatchObject({ inputTokens: 12, outputTokens: 40 })
    expect(Array.isArray(out.raw)).toBe(true)
    const body = sent!.body
    expect(body['messages']).toEqual([{ role: 'user', content: '方法是什么？' }])
    expect(JSON.stringify(body)).not.toContain('document')
    // 思考深度选"自动"：不指定，用模型自己的默认
    expect(body['output_config']).toBeUndefined()
    expect(body['fallbacks']).toBe('default')
    expect(sent!.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01')
  })

  it('replays earlier answers exactly as the API returned them', async () => {
    let body: { messages: { role: string; content: unknown }[] } | null = null
    const fetch = async (_: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return sse([
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' }
      ])
    }
    const raw = [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'A' }]
    const p = anthropicProvider({ vendor: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '' }, 'k', fetch)
    await p.run(req({ turns: [{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'A⟦1|x⟧', raw, rawProvider: 'anthropic' }, { role: 'user', text: 'q2' }] }))
    expect(body!.messages[1]!.content).toEqual(raw)
    expect(body!.messages[2]!.content).toBe('q2')
  })

  it('reports a refusal instead of an empty answer', async () => {
    const fetch = async () => sse([
      { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'message_delta', delta: { stop_reason: 'refusal', stop_sequence: null }, usage: { output_tokens: 0 } },
      { type: 'message_stop' }
    ])
    const p = anthropicProvider({ vendor: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '' }, 'k', fetch)
    await expect(p.run(req())).rejects.toMatchObject({ code: 'refusal' })
  })

  it('maps a bad key to a clear error', async () => {
    const fetch = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), { status: 401, headers: { 'content-type': 'application/json' } })
    const p = anthropicProvider({ vendor: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '' }, 'bad', fetch)
    await expect(p.run(req())).rejects.toMatchObject({ code: 'auth' })
  })
})

describe('thinking depth', () => {
  it('sends the chosen depth to Anthropic and explains when a model cannot take it', async () => {
    let body: Record<string, unknown> = {}
    const ok = async (_: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'effort is not supported on this model' } }), { status: 400, headers: { 'content-type': 'application/json' } })
    }
    const p = anthropicProvider({ vendor: 'anthropic', provider: 'anthropic', model: 'claude-haiku-4-5', baseUrl: '' }, 'test-key', ok)
    await expect(p.run(req({ effort: 'high' }))).rejects.toThrow('思考深度')
    expect(body['output_config']).toEqual({ effort: 'high' })
  })

  it('sends reasoning_effort to OpenAI-compatible services, capped at high', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetch = async (_: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }
    const p = openaiProvider({ vendor: 'custom', provider: 'openai', model: 'o-model', baseUrl: 'https://api.example.test/v1' }, 'k', fetch)
    await p.run(req())
    await p.run(req({ effort: 'low' }))
    await p.run(req({ effort: 'max' }))
    await p.run(req({ quick: true }))
    expect(bodies.map((b) => b['reasoning_effort'])).toEqual([undefined, 'low', 'high', undefined])
  })

  it('remembers the chosen depth; asking uses it, translating stays fast', async () => {
    const dir = tmp()
    const s = new AiSettings(dir, fakeCrypt())
    expect(s.effort()).toBe('auto')
    s.setEffort('high')
    expect(new AiSettings(dir, fakeCrypt()).effort()).toBe('high')
    expect(() => s.setEffort('extreme')).toThrow()
  })
})

describe('thinking depth per model', () => {
  it('reads which levels each Claude model supports from the model list', async () => {
    const lvl = (on: string[]) => Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max'].map((l) => [l, { supported: on.includes(l) }]))
    const fetch = async () =>
      Response.json({
        data: [
          { type: 'model', id: 'claude-new', display_name: 'New', created_at: '2026-01-01T00:00:00Z', capabilities: { effort: { supported: true, ...lvl(['low', 'medium', 'high', 'max']) } } },
          { type: 'model', id: 'claude-old', display_name: 'Old', created_at: '2025-01-01T00:00:00Z', capabilities: { effort: { supported: false, ...lvl([]) } } },
          { type: 'model', id: 'claude-proxy', display_name: 'Proxy', created_at: '2025-01-01T00:00:00Z', capabilities: null }
        ],
        has_more: false,
        first_id: 'claude-new',
        last_id: 'claude-proxy'
      })
    const p = anthropicProvider({ vendor: 'anthropic', provider: 'anthropic', model: '', baseUrl: '' }, 'test-key', fetch)
    const ms = await p.models(new AbortController().signal)
    expect(ms.map((m) => m.efforts)).toEqual([['low', 'medium', 'high', 'max'], [], undefined])
  })

  it('reads reasoning support from services that list supported parameters', async () => {
    const fetch = async () => Response.json({ data: [{ id: 'r1', supported_parameters: ['reasoning', 'tools'] }, { id: 'plain', supported_parameters: ['tools'] }, { id: 'unknown' }] })
    const p = openaiProvider({ vendor: 'custom', provider: 'openai', model: '', baseUrl: 'https://router.example.test/v1' }, 'k', fetch)
    const ms = await p.models(new AbortController().signal)
    expect(Object.fromEntries(ms.map((m) => [m.id, m.efforts]))).toEqual({ r1: ['low', 'medium', 'high'], plain: [], unknown: undefined })
  })

  it('falls back to the nearest shallower level the model has', () => {
    expect(resolveEffort('xhigh', ['low', 'medium', 'high', 'max'])).toBe('high')
    expect(resolveEffort('low', ['high', 'max'])).toBe('high')
    expect(resolveEffort('max', [])).toBeUndefined()
    expect(resolveEffort('auto', ['low'])).toBeUndefined()
    expect(levelsFor('openai')).toEqual(['low', 'medium', 'high'])
    expect(levelsFor('anthropic', { id: 'x', efforts: ['max', 'low'] })).toEqual(['low', 'max'])
  })

  it('asks with the level the selected model actually supports', async () => {
    const dir = tmp()
    const settings = new AiSettings(dir, fakeCrypt())
    settings.saveService({ vendor: 'anthropic', baseUrl: '' }, 'k')
    const seen: RunRequest[] = []
    const events: AiEvent[] = []
    const svc = new AiService({
      conversations: convs(),
      settings,
      emit: (e) => events.push(e),
      onStatus: () => {},
      fetch: async () => new Response(''),
      provider: () => ({
        run: async (r) => (seen.push(r), { text: 'a', model: 'm', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }),
        models: async () => [{ id: 'two-levels', efforts: ['low', 'high'] }, { id: 'fixed', efforts: [] }]
      })
    })
    await svc.models('anthropic')
    settings.setEffort('xhigh')
    const ask = async (model: string, paper: string) => {
      settings.select({ service: 'anthropic', model })
      events.length = 0
      svc.ask(paper, 'q')
      for (let i = 0; i < 20 && !events.some((e) => e.type !== 'delta'); i++) await new Promise((r) => setTimeout(r, 5))
    }
    await ask('two-levels', 'pa')
    await ask('fixed', 'pb')
    expect(seen.map((r) => r.effort)).toEqual(['high', undefined])
  })
})

describe('translate engine', () => {
  it('saving an account switches translation to it, and translations go to that service only', async () => {
    const dir = tmp()
    const settings = new AiSettings(dir, fakeCrypt())
    const urls: string[] = []
    const events: AiEvent[] = []
    let ran = 0
    const svc = new AiService({
      conversations: convs(),
      settings,
      emit: (e) => events.push(e),
      onStatus: () => {},
      fetch: async (u) => (urls.push(String(u)), new Response(JSON.stringify({ trans_result: [{ dst: '稳健的' }] }))),
      provider: () => ({ run: async () => (ran++, { text: '', model: 'm', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }), models: async () => [] })
    })
    expect(svc.status().translate).toEqual({ engine: 'ai', auto: true, apple: 'unavailable', ready: false, accounts: [] })
    expect(() => svc.saveTranslateAccount({ engine: 'baidu', id: '' }, 's')).toThrow(/APP ID/)
    const st = svc.saveTranslateAccount({ engine: 'baidu', id: '2024' }, 'secret')
    expect(st.translate).toEqual({ engine: 'baidu', auto: false, apple: 'unavailable', ready: true, accounts: [{ engine: 'baidu', id: '2024', region: '', hasSecret: true }] })
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).not.toContain('secret')
    const id = svc.translate('robust')
    for (let i = 0; i < 20 && !events.length; i++) await new Promise((r) => setTimeout(r, 5))
    expect(events).toEqual([{ requestId: id, type: 'done', text: '稳健的', usage: expect.anything() }])
    expect(urls).toEqual(['https://fanyi-api.baidu.com/api/trans/vip/translate'])
    expect(ran).toBe(0)
    // 换回 AI、删掉账号
    expect(new AiSettings(dir, fakeCrypt()).translateEngine()).toBe('baidu')
    expect(svc.saveTranslateAccount({ engine: 'baidu' }, null).translate).toEqual({ engine: 'ai', auto: true, apple: 'unavailable', ready: false, accounts: [] })
    expect(() => svc.setTranslateEngine('google')).toThrow()
  })

  it('uses macOS translation by default once it is installed, and points there before', async () => {
    const dir = tmp()
    let apple: 'installed' | 'supported' = 'supported'
    const asked: [string, boolean][] = []
    const events: AiEvent[] = []
    const svc = new AiService({
      conversations: convs(),
      settings: new AiSettings(dir, fakeCrypt()),
      emit: (e) => events.push(e),
      onStatus: () => {},
      fetch: async () => { throw new Error('不该联网') },
      apple: {
        status: async () => apple,
        translate: async (text, en) => {
          if (apple !== 'installed') throw new AiError('no_key', '要先下载')
          asked.push([text, en])
          return en ? 'robust' : '稳健的'
        }
      }
    })
    // 语言还没下载：指向系统翻译，但还不能用（双击不翻）
    expect((await svc.checkApple()).translate).toMatchObject({ engine: 'apple', auto: true, apple: 'supported', ready: false })
    const first = svc.translate('robust')
    for (let i = 0; i < 20 && !events.length; i++) await new Promise((r) => setTimeout(r, 5))
    expect(events[0]).toMatchObject({ requestId: first, type: 'error', code: 'no_key' })
    // 下载好了
    apple = 'installed'
    expect((await svc.checkApple()).translate).toMatchObject({ engine: 'apple', ready: true })
    events.length = 0
    svc.translate('稳健')
    for (let i = 0; i < 20 && !events.length; i++) await new Promise((r) => setTimeout(r, 5))
    expect(events[0]).toMatchObject({ type: 'done', text: 'robust' })
    expect(asked).toEqual([['稳健', true]])
    // 用户自己选了 AI 就听用户的
    expect(svc.setTranslateEngine('ai').translate).toMatchObject({ engine: 'ai', auto: false })
  })
})

describe('openai-compatible provider', () => {
  it('sends only the conversation and streams the answer', async () => {
    let body: { messages: { role: string; content: string }[] } | null = null
    const fetch = async (_: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      const chunks = ['方法', '是两种都存。']
      const lines = chunks.map((c) => `data: ${JSON.stringify({ model: 'deepseek-chat', choices: [{ delta: { content: c } }] })}\n\n`)
      lines.push(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 60 } } })}\n\n`, 'data: [DONE]\n\n')
      return new Response(lines.join(''), { headers: { 'content-type': 'text/event-stream' } })
    }
    const p: Provider = openaiProvider({ vendor: 'custom', provider: 'openai', model: 'deepseek-chat', baseUrl: 'https://api.example.test/v1' }, 'k', fetch)
    const r = req()
    const out = await p.run(r)
    expect(out.text).toBe('方法是两种都存。')
    expect(out.usage).toMatchObject({ inputTokens: 40, cacheReadTokens: 60, outputTokens: 9, costUsd: null })
    expect(body!.messages.map((m) => m.role)).toEqual(['system', 'user'])
    expect(body!.messages[1]!.content).toBe('方法是什么？')
  })
})

describe('service', () => {
  const setup = (run: Provider['run']) => {
    const dir = tmp()
    const settings = new AiSettings(dir, fakeCrypt())
    settings.saveService({ vendor: 'anthropic', baseUrl: '' }, 'k')
    settings.select({ service: 'anthropic', model: 'claude-opus-5-5' })
    const events: AiEvent[] = []
    const seen: RunRequest[] = []
    const svc = new AiService({
      conversations: convs(),
      settings,
      emit: (e) => events.push(e),
      onStatus: () => {},
      fetch: async () => new Response(''),
      provider: () => ({ run: (r) => (seen.push(r), run(r)), models: async () => [{ id: 'claude-opus-5-5' }] })
    })
    const settle = async () => { for (let i = 0; i < 20 && !events.some((e) => e.type !== 'delta'); i++) await new Promise((r) => setTimeout(r, 5)) }
    return { svc, events, seen, settle, settings }
  }

  it('keeps old conversations when starting a new one, and each has its own history', async () => {
    const { svc, seen, settle, events } = setup(async () => ({ text: 'a' + seen.length, model: 'm', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }))
    const ask = async (q: string, quote?: string) => {
      events.length = 0
      svc.ask('ph', q, quote)
      await settle()
    }
    expect(svc.conversations('ph')).toEqual({ current: null, list: [] })
    await ask('What is the main claim of the attention section in this paper?')
    const first = svc.conversations('ph')
    expect(first.list).toHaveLength(1)
    expect(first.list[0]!.title).toBe(titleFor('What is the main claim of the attention section in this paper?'))
    expect(first.list[0]!.title).toMatch(/^What is the main claim .*…$/)
    expect(first.current).toBe(first.list[0]!.id)
    svc.newConversation('ph')
    expect(svc.conversation('ph')).toEqual([])
    await ask('这是什么意思？', 'scaled dot-product attention divides by the square root')
    const both = svc.conversations('ph')
    expect(both.list.map((c) => c.title)).toEqual([titleFor('这是什么意思？', 'scaled dot-product attention divides by the square root'), first.list[0]!.title])
    // 新对话只发它自己的历史
    expect(seen[1]!.turns).toHaveLength(1)
    // 切回旧的，接着问，带的是旧的历史
    expect(svc.openConversation('ph', first.current!).map((t) => t.text)).toEqual(['What is the main claim of the attention section in this paper?', 'a1'])
    await ask('and then?')
    expect(seen[2]!.turns.map((t) => t.text)).toEqual(['What is the main claim of the attention section in this paper?', 'a1', 'and then?'])
    svc.renameConversation('ph', first.current!, '  注意力  的主张 ')
    expect(svc.conversations('ph').list[0]).toMatchObject({ title: '注意力 的主张', questions: 2 })
    svc.deleteConversation('ph', first.current!)
    expect(svc.conversations('ph')).toMatchObject({ current: null, list: [{ title: titleFor('这是什么意思？', 'scaled dot-product attention divides by the square root') }] })
  })

  it('reads the old conversation files into the database once, and keeps the files aside', () => {
    const { svc } = setup(async () => ({ text: '', model: 'm', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }))
    const conversations = (svc as unknown as { d: { conversations: ReturnType<typeof convs> } }).d.conversations
    const dir = tmp()
    mkdirSync(join(dir, 'conversations'), { recursive: true })
    // 最早的格式：一篇论文一个对话
    writeFileSync(join(dir, 'conversations', 'old.json'), JSON.stringify({ version: 1, turns: [{ role: 'user', text: 'q1', at: '2026-11-01T00:00:00Z' }, { role: 'assistant', text: 'a1', at: '2026-11-01T00:01:00Z' }] }))
    // 0.1.4 的格式：好几个对话，记着开着哪个
    const raw = [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'text', text: 'b1' }]
    writeFileSync(join(dir, 'conversations', 'p2.json'), JSON.stringify({ version: 2, current: 'c2', conversations: [
      { id: 'c1', title: '第一个', createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:01:00Z', turns: [{ role: 'user', text: 'x', at: '2026-11-02T00:00:00Z' }] },
      { id: 'c2', title: '第二个', createdAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-03T00:01:00Z', turns: [{ role: 'user', text: 'y', quote: '原文', at: '2026-11-03T00:00:00Z' }, { role: 'assistant', text: 'b1', raw, rawProvider: 'anthropic', model: 'claude-opus-5-5', at: '2026-11-03T00:01:00Z' }] }
    ] }))
    writeFileSync(join(dir, 'conversations', 'bad.json'), '{not json')
    expect(importConversationFiles(dir, conversations)).toBe(2)
    expect(svc.conversations('old')).toMatchObject({ list: [{ title: 'q1', updatedAt: '2026-11-01T00:01:00Z', questions: 1 }] })
    expect(svc.conversation('old').map((t) => t.text)).toEqual(['q1', 'a1'])
    expect(svc.conversations('p2')).toEqual({ current: 'c2', list: [
      { id: 'c2', title: '第二个', updatedAt: '2026-11-03T00:01:00Z', questions: 1 },
      { id: 'c1', title: '第一个', updatedAt: '2026-11-02T00:00:00Z', questions: 1 }
    ] })
    expect(svc.conversation('p2')).toEqual([{ role: 'user', text: 'y', quote: '原文', at: '2026-11-03T00:00:00Z' }, { role: 'assistant', text: 'b1', model: 'claude-opus-5-5', at: '2026-11-03T00:01:00Z' }])
    // 思考块还在，下次问同一个模型时原样发回去
    expect(conversations.turns('c2')[1]!.raw).toEqual(raw)
    // 读过的文件挪到一边，坏的留在原地；再读一次什么都不变
    expect(existsSync(join(dir, 'conversations', 'p2.json'))).toBe(false)
    expect(existsSync(join(dir, 'conversations-imported', 'p2.json'))).toBe(true)
    expect(existsSync(join(dir, 'conversations', 'bad.json'))).toBe(true)
    writeFileSync(join(dir, 'conversations', 'p2.json'), readFileSync(join(dir, 'conversations-imported', 'p2.json')))
    importConversationFiles(dir, conversations)
    expect(svc.conversations('p2').list).toHaveLength(2)
    expect(svc.conversation('p2')).toHaveLength(2)
  })

  it('keeps the conversation and leaves failed turns out of later requests', async () => {
    let n = 0
    const { svc, events, seen, settle, settings } = setup(async (r) => {
      n++
      if (n === 2) throw Object.assign(new Error('boom'), {})
      r.onText('答' + n)
      return { text: '答' + n, raw: [{ type: 'text', text: '答' + n }], model: 'claude-opus-5-5', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.01 } }
    })
    svc.ask('p1', '问1')
    await settle()
    events.length = 0
    svc.ask('p1', '问2', 'some quote')
    await settle()
    expect(events.at(-1)).toMatchObject({ type: 'error' })
    events.length = 0
    svc.ask('p1', '问3')
    await settle()
    expect(seen[2]!.turns.map((t) => t.text)).toEqual(['问1', '答1', '问3'])
    expect(seen[2]!.turns[1]!.raw).toEqual([{ type: 'text', text: '答1' }])
    const conv = svc.conversation('p1')
    expect(conv.map((t) => [t.role, t.text || t.error])).toEqual([['user', '问1'], ['assistant', '答1'], ['user', '问2'], ['assistant', 'boom'], ['user', '问3'], ['assistant', '答3']])
    expect(conv[2]!.quote).toBe('some quote')
    expect(JSON.stringify(conv)).not.toContain('"raw"')
    expect(settings.usage().calls).toBe(2)
  })

  it('sends the selected passage with the question, never the paper', async () => {
    const { svc, seen, settle } = setup(async () => ({ text: 'a', model: 'm', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }))
    svc.ask('p3', '这是什么意思？', 'We keep  both.')
    await settle()
    expect(seen[0]!.turns).toEqual([{ role: 'user', text: '关于论文里的这段文字：「We keep both.」\n\n这是什么意思？' }])
    expect(Object.keys(seen[0]!)).not.toContain('paper')
  })

  it('reads book details from the first pages it is handed: text when there is some, images otherwise', async () => {
    const answer = '{"title": "深度学习", "authors": ["张三"], "publisher": "示例出版社", "year": 2017, "isbn": null, "doi": null}'
    const { svc, seen } = setup(async () => ({ text: answer, model: 'm', usage: { inputTokens: 5, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }))
    const img = { mime: 'image/jpeg' as const, base64: 'AAAA' }
    expect(await svc.identify({ text: '深度学习 张三 著', images: [img] })).toMatchObject({ ok: true, meta: { title: '深度学习', venue: '示例出版社', source: 'ai' } })
    expect(seen[0]!.turns[0]).toEqual({ role: 'user', text: '下面是这份 PDF 前几页的文字：\n\n深度学习 张三 著' })
    expect(seen[0]!.system).toContain('JSON')
    await svc.identify({ images: [img, img, img, img, img] })
    expect(seen[1]!.turns[0]!.images).toHaveLength(4)
    expect(await svc.identify({})).toMatchObject({ ok: false })
    expect(seen).toHaveLength(2)
    expect(svc.status().usage.calls).toBe(2)
  })

  it('tells the user when the model answer has no title, and hints at a model that cannot see images', async () => {
    const none = setup(async () => ({ text: '看不清。', model: 'm', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }))
    expect(await none.svc.identify({ text: 'x' })).toEqual({ ok: false, message: 'AI 没能从前几页读出标题。' })
    const blind = setup(async () => { throw new AiError('other', '服务出错（400）') })
    const r = await blind.svc.identify({ images: [{ mime: 'image/jpeg', base64: 'AAAA' }] })
    expect(r).toMatchObject({ ok: false })
    expect((r as { message: string }).message).toContain('不能看图')
  })

  it('sends page images in the shape each kind of service expects', async () => {
    let body: { messages: { role: string; content: unknown }[] } | undefined
    const p = openaiProvider({ vendor: 'custom', provider: 'openai', model: 'm', baseUrl: 'http://localhost:1/v1' }, null, async (_u, init) => {
      body = JSON.parse(String(init?.body))
      return new Response('data: [DONE]\n\n')
    })
    await p.run(req({ turns: [{ role: 'user', text: '看图', images: [{ mime: 'image/jpeg', base64: 'AAAA' }] }] }))
    expect(body!.messages[1]!.content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }, { type: 'text', text: '看图' }])
  })

  it('translates only the selected text with the glossary, and keeps it out of the conversation', async () => {
    const { svc, seen, settle, settings } = setup(async () => ({ text: '注意力头', model: 'm', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }))
    svc.translate('each atten-\ntion  head', [{ term: 'attention head', translation: '注意力头' }])
    await settle()
    expect(seen[0]!.turns).toEqual([{ role: 'user', text: 'each attention head' }])
    expect(seen[0]!.system).toContain('- attention head → 注意力头')
    expect(seen[0]!.quick).toBe(true)
    expect(seen[0]!.effort).toBeUndefined()
    settings.setEffort('max')
    svc.ask('p8', 'q')
    await settle()
    expect(seen[1]!.effort).toBe('max')
    expect(svc.conversation('p9')).toEqual([])
    expect(() => svc.translate('   ')).toThrow()
  })

  it('sends raw thinking back only to the model that wrote it', async () => {
    const { svc, seen, settle, settings, events } = setup(async () => ({ text: 'a', raw: [{ type: 'thinking', thinking: 'x' }], model: 'm', usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }))
    svc.ask('p2', 'q1')
    await settle()
    events.length = 0
    svc.ask('p2', 'q2')
    await settle()
    expect(seen[1]!.turns[1]!.raw).toBeDefined()
    events.length = 0
    settings.select({ service: 'anthropic', model: 'claude-sonnet-5-5' })
    svc.ask('p2', 'q3')
    await settle()
    expect(seen[2]!.turns[1]!.raw).toBeUndefined()
    expect(svc.conversation('p2')[1]!.model).toBe('claude-opus-5-5')
  })

  it('without a key every AI call fails gently', async () => {
    const dir = tmp()
    const events: AiEvent[] = []
    const svc = new AiService({ conversations: convs(), settings: new AiSettings(dir, fakeCrypt()), emit: (e) => events.push(e), onStatus: () => {}, fetch: async () => new Response('') })
    svc.ask('p1', 'x')
    await new Promise((r) => setTimeout(r, 10))
    expect(events[0]).toMatchObject({ type: 'error', code: 'no_key' })
  })

  it('attaches retrieved paper context only to outgoing model request, not stored turn text', async () => {
    const dir = tmp()
    const events: AiEvent[] = []
    const seen: RunRequest[] = []
    const settings = new AiSettings(dir, fakeCrypt())
    settings.saveService({ vendor: 'anthropic', baseUrl: '' }, 'k')
    settings.select({ service: 'anthropic', model: 'claude-opus-5-5' })
    const svc = new AiService({
      conversations: convs(),
      settings,
      contextFor: (paperId, question) => ({
        system: 'GROUNDED_SYSTEM',
        context: `[第 2 页] Retrieved context for ${paperId}: ${question}`
      }),
      emit: (e) => events.push(e),
      onStatus: () => {},
      fetch: async () => new Response(''),
      provider: () => ({
        run: async (r) => {
          seen.push(r)
          return { text: 'Answer⟦2|Retrieved context⟧', model: 'claude-opus-5-5', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }
        },
        models: async () => [{ id: 'claude-opus-5-5' }]
      })
    })
    svc.ask('paper-rag', 'What is the method?')
    for (let i = 0; i < 20 && !events.some((e) => e.type === 'done'); i++) await new Promise((r) => setTimeout(r, 5))
    expect(seen[0]!.system).toBe('GROUNDED_SYSTEM')
    expect(seen[0]!.turns[0]!.text).toContain('[第 2 页] Retrieved context for paper-rag')
    expect(svc.conversation('paper-rag')[0]!.text).toBe('What is the method?')
  })
})

describe('model lists', () => {
  it('lists chat models from an OpenAI-compatible service', async () => {
    let got = ''
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      got = String(url) + ' ' + new Headers(init?.headers).get('authorization')
      return Response.json({ data: [{ id: 'm-b' }, { id: 'text-embedding-3' }, { id: 'm-a', name: 'Model A' }] })
    }
    const p = openaiProvider({ vendor: 'deepseek', provider: 'openai', model: '', baseUrl: '' }, 'k', fetch)
    expect(await p.models(new AbortController().signal)).toEqual([{ id: 'm-a', name: 'Model A' }, { id: 'm-b', name: undefined }])
    expect(got).toBe('https://api.deepseek.com/v1/models Bearer k')
  })

  it('asks for a key before listing models, then caches the list and picks a familiar default', async () => {
    const dir = tmp()
    const settings = new AiSettings(dir, fakeCrypt())
    let calls = 0
    const svc = new AiService({ conversations: convs(), settings, emit: () => {}, onStatus: () => {}, fetch: async () => new Response(''), provider: () => ({ run: async () => { throw new Error('no') }, models: async () => (calls++, [{ id: 'claude-haiku-5-5' }, { id: 'claude-opus-5-5' }]) }) })
    settings.saveService({ vendor: 'openai', baseUrl: '' })
    expect(await svc.models('openai')).toMatchObject({ ok: false, message: expect.stringContaining('Key') })
    svc.saveService({ vendor: 'anthropic', baseUrl: '' }, 'k')
    expect(await svc.models('anthropic')).toMatchObject({ ok: true })
    await svc.models('anthropic')
    expect(calls).toBe(1)
    await svc.models('anthropic', true)
    expect(calls).toBe(2)
    expect(settings.selection()).toEqual({ service: 'anthropic', model: 'claude-opus-5-5' })
  })
})
