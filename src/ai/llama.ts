import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { join } from 'node:path'

export interface Message {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export class AiError extends Error {
  constructor(readonly code: 'start' | 'exit' | 'http' | 'cancel' | 'length', message: string) {
    super(message)
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no port'))))
    })
  })

/** 논리 코어의 절반만 쓴다. 진료 프로그램이 함께 켜져 있을 수 있다. */
const threads = () => Math.max(2, Math.min(8, Math.floor(cpus().length / 2)))

export class LlamaServer {
  private child: ChildProcess | undefined
  private port = 0
  private readonly key = randomBytes(24).toString('hex')
  onExit?: () => void

  constructor(private readonly engineDir: string, private readonly extraArgs: string[] = []) {}

  get running() {
    return this.child !== undefined
  }

  get pid() {
    return this.child?.pid
  }

  async start(modelPath: string, signal?: AbortSignal): Promise<void> {
    await this.stop()
    this.port = await freePort()
    const child = spawn(
      join(this.engineDir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'),
      [
        '-m', modelPath, '--host', '127.0.0.1', '--port', String(this.port), '-c', '8192', '-np', '1',
        '--offline', '--no-webui', '--no-slots', '--log-disable', '--reasoning', 'off', '--cors-origins', 'localhost',
        '--cache-ram', '512', '--sleep-idle-seconds', '600', '--prio', '-1',
        ...(process.platform === 'win32' ? ['-t', String(threads()), '-tb', String(threads())] : []),
        ...this.extraArgs
      ],
      // 열쇠를 명령줄에 넣으면 작업 관리자에 보이므로 환경 변수로 전달한다.
      { cwd: this.engineDir, stdio: 'ignore', windowsHide: true, env: { ...process.env, LLAMA_API_KEY: this.key } }
    )
    this.child = child
    let failed = false
    child.once('error', () => (failed = true))
    child.once('exit', () => {
      failed = true
      if (this.child === child) {
        this.child = undefined
        this.onExit?.()
      }
    })
    const deadline = Date.now() + 5 * 60_000 // 느린 디스크에서 수 GB를 읽을 수 있다.
    while (Date.now() < deadline) {
      if (failed) throw new AiError('start', 'AI를 시작하지 못했어요. 메모리가 부족하거나 백신이 막았을 수 있어요.')
      if (signal?.aborted) { await this.stop(); throw new AiError('cancel', '취소했어요.') }
      try {
        if ((await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2000) })).ok) return
      } catch { /* 아직 준비 중 */ }
      await new Promise((r) => setTimeout(r, 250))
    }
    await this.stop()
    throw new AiError('start', 'AI를 준비하는 데 너무 오래 걸려요. 더 가벼운 AI를 골라 보세요.')
  }

  async stop(): Promise<void> {
    const child = this.child
    this.child = undefined
    if (!child || child.exitCode !== null) return
    const done = new Promise<void>((r) => child.once('exit', () => r()))
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    await done
    clearTimeout(timer)
  }

  private async post(body: object, signal?: AbortSignal): Promise<Response> {
    let response: Response
    try {
      response = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
        body: JSON.stringify({ temperature: 0, chat_template_kwargs: { enable_thinking: false }, ...body }),
        signal
      })
    } catch {
      if (signal?.aborted) throw new AiError('cancel', '취소했어요.')
      throw new AiError('exit', 'AI가 멈췄어요. 다시 시도해 주세요.')
    }
    if (!response.ok) throw new AiError('http', response.status === 400 ? '내용이 너무 길어요. 줄여서 다시 시도해 주세요.' : 'AI가 답하지 못했어요. 다시 시도해 주세요.')
    return response
  }

  async json(messages: Message[], schema: object, signal?: AbortSignal, maxTokens = 1200): Promise<string> {
    const response = await this.post({ messages, max_tokens: maxTokens, response_format: { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema } } }, signal)
    const data = (await response.json()) as { choices: { message: { content: string }; finish_reason: string }[] }
    if (data.choices[0].finish_reason === 'length') throw new AiError('length', '요청이 너무 복잡해요. 나눠서 요청해 주세요.')
    return data.choices[0].message.content
  }

  async stream(messages: Message[], onText: (text: string) => void, signal?: AbortSignal, maxTokens = 2000): Promise<void> {
    const response = await this.post({ messages, stream: true, max_tokens: maxTokens, temperature: 0.3 }, signal)
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for await (const chunk of response.body!) {
        buffer += decoder.decode(chunk, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop()!
        for (const line of lines) {
          if (!line.startsWith('data: ') || line.startsWith('data: [DONE]')) continue
          const text = JSON.parse(line.slice(6)).choices?.[0]?.delta?.content
          if (text) onText(text)
        }
      }
    } catch {
      if (signal?.aborted) throw new AiError('cancel', '취소했어요.')
      throw new AiError('exit', 'AI가 멈췄어요. 다시 시도해 주세요.')
    }
  }

  /** 고정된 안내문을 미리 읽혀 첫 요청의 대기 시간을 줄인다. */
  async warmUp(system: string) {
    await this.post({ messages: [{ role: 'system', content: system }, { role: 'user', content: 'today:' }], max_tokens: 1 }).catch(() => undefined)
  }
}
