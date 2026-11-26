// 小莓ERP系统 —— Durable Object 实时同步网关
// 网页端 GET /api/stream 建立 SSE；任意一端写数据后 worker 调 broadcast 推送 update 事件
export class Realtime {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.clients = new Map();
    this.idc = 0;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const owner = request.headers.get('x-owner');
    if (url.pathname === '/broadcast') {
      try {
        const msg = await request.json();
        this.broadcast(msg);
      } catch (e) {}
      return new Response('ok');
    }
    // SSE 订阅
    const enc = new TextEncoder();
    const id = ++this.idc;
    const stream = new ReadableStream({
      start: (controller) => {
        this.clients.set(id, controller);
        const send = (ev, data) => {
          try { controller.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`)); } catch (e) {}
        };
        send('hello', { ok: true, owner });
        const hb = setInterval(() => send('ping', { t: Date.now() }), 25000);
        request.signal.addEventListener('abort', () => {
          clearInterval(hb);
          this.clients.delete(id);
          try { controller.close(); } catch (e) {}
        });
      },
    });
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        'connection': 'keep-alive',
        'access-control-allow-origin': '*',
      },
    });
  }

  broadcast(msg) {
    const enc = new TextEncoder();
    const data = `event: update\ndata: ${JSON.stringify(msg)}\n\n`;
    for (const c of this.clients.values()) {
      try { c.enqueue(enc.encode(data)); } catch (e) {}
    }
  }
}
