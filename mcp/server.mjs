#!/usr/bin/env node
/**
 * Convo Insight 本地任务 MCP server（stdio / JSON-RPC 2.0，零依赖，Node 18+）。
 *
 * - 传输：newline-delimited JSON over stdin/stdout；stdout 只写协议消息，日志走 stderr。
 * - 能力：8 个任务工具（列清单 / 查未完成 / 查已完成 / 搜任务 / 新建·完成·作废·改期）。
 * - 数据：与桌面软件共享同一个本机 tasks.json，见 task-store.mjs。
 * - 网络：本进程没有任何 HTTP / WebSocket / fetch 调用，聊天数据与任务都不出本机。
 *
 * 启动：node mcp/server.mjs
 * 配置：见 mcp/mcp-config.example.json（把 args 里的路径改成本机绝对路径）。
 */
import readline from 'node:readline';
import { readStore, writeStore, tasksPath } from './task-store.mjs';
import { TASK_TOOL_DEFINITIONS, runTool } from './task-core.mjs';

const DEFAULT_PROTOCOL = '2024-11-05';
const SERVER_INFO = { name: 'convo-insight-tasks', version: '0.3.0' };

function send(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function sendError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

function handle(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  const { id, method, params } = message;
  // 通知（无 id）一律不回复；notifications/initialized 等都属于这一类。
  if (id === undefined || id === null) return;

  try {
    switch (method) {
      case 'initialize': {
        const requested = typeof params?.protocolVersion === 'string'
          ? params.protocolVersion
          : DEFAULT_PROTOCOL;
        send(id, {
          protocolVersion: requested || DEFAULT_PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO
        });
        break;
      }
      case 'ping':
        send(id, {});
        break;
      case 'tools/list':
        send(id, { tools: TASK_TOOL_DEFINITIONS });
        break;
      case 'resources/list':
        send(id, { resources: [] });
        break;
      case 'prompts/list':
        send(id, { prompts: [] });
        break;
      case 'tools/call': {
        const name = typeof params?.name === 'string' ? params.name : '';
        const args = params?.arguments && typeof params.arguments === 'object'
          ? params.arguments
          : {};
        const file = tasksPath();
        // 每次调用都读最新文件：桌面软件里的勾选/新建能被 MCP 立刻看到。
        const { store, result, changed } = runTool(readStore(file), name, args);
        if (changed) writeStore(store, file);
        send(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
        break;
      }
      default:
        sendError(id, -32601, `Method not found: ${String(method)}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (method === 'tools/call') {
      send(id, {
        content: [{ type: 'text', text: `工具调用失败：${reason}` }],
        isError: true
      });
    } else {
      sendError(id, -32603, reason);
    }
  }
}

process.stderr.write(`[convo-mcp] ready; shared file=${tasksPath()}\n`);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    sendError(null, -32700, 'Parse error: 每行必须是完整 JSON-RPC 消息');
    return;
  }
  if (Array.isArray(parsed)) {
    for (const item of parsed) handle(item);
  } else {
    handle(parsed);
  }
});
rl.on('close', () => process.exit(0));
