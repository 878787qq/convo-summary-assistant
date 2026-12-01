import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { TASK_TOOL_NAMES, simpleHash as tsSimpleHash } from '@convo/shared';
import {
  TaskToolbox,
  TASK_TOOL_DEFINITIONS as TS_DEFS,
  normalizeTitle as tsNormalizeTitle,
  resolveDueDate as tsResolveDueDate,
  taskFingerprint as tsFingerprint
} from '@convo/agents';
import type { TaskItem } from '@convo/shared';
// @ts-ignore 纯 JS 模块，由 Vitest 直接加载
import * as mcp from '../../mcp/task-core.mjs';

const SERVER = path.resolve(process.cwd(), 'mcp/server.mjs');
const BASE = new Date('2026-11-24T10:00:00+08:00');
const STAMP = '2026-11-24T02:00:00.000Z';

interface RpcMessage {
  jsonrpc: '2.0';
  id?: number;
  method: string;
  params?: Record<string, unknown>;
}

interface RpcReply {
  id: number;
  result?: { content?: Array<{ type: string; text: string }>; tools?: Array<{ name: string }> };
  error?: { code: number; message: string };
}

function runMcp(messages: RpcMessage[], dir: string): Promise<RpcReply[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, CONVO_INSIGHT_DATA_DIR: dir },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { out += chunk; });
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', () => {
      try {
        resolve(out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as RpcReply));
      } catch (error) {
        reject(error);
      }
    });
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdin.end();
  });
}

function textOf(replies: RpcReply[], id: number): string {
  const reply = replies.find((item) => item.id === id);
  return reply?.result?.content?.[0]?.text ?? '';
}

describe('TS 工具层与本地 MCP 实现的一致性', () => {
  it('工具名与 JSON Schema 清单完全一致', () => {
    expect(mcp.TASK_TOOL_NAMES).toEqual([...TASK_TOOL_NAMES]);
    expect(mcp.TASK_TOOL_DEFINITIONS.map((item: { name: string }) => item.name))
      .toEqual(TS_DEFS.map((item) => item.name));
  });

  it('哈希、标题归一化、去重指纹逐项一致', () => {
    expect(mcp.simpleHash('会话洞察')).toBe(tsSimpleHash('会话洞察'));
    for (const title of ['交报名表', ' 交、报名表！ ', '#接龙 1. 张三']) {
      expect(mcp.normalizeTitle(title)).toBe(tsNormalizeTitle(title));
    }
    for (const input of [{ title: '交报名表', project: '班级群' }, { title: 'A', project: 'inbox' }]) {
      expect(mcp.taskFingerprint(input)).toBe(tsFingerprint(input));
    }
  });

  it('相对日期转绝对日期的结果一致', () => {
    for (const value of ['今天', '明天', '后天', '下周三', '本周日', '11月28日', '2026-12-01', '不知道']) {
      expect(mcp.resolveDueDate(value, BASE)).toBe(tsResolveDueDate(value, BASE));
    }
    expect(mcp.resolveDueDate('明天', BASE)).toBe('2026-11-25');
  });

  it('去重三查与状态机语义一致', () => {
    const seed: TaskItem[] = [{
      id: 'task_seed', title: '交报名表', status: 'open', project: '班级群',
      fingerprint: tsFingerprint({ title: '交报名表', project: '班级群' }),
      createdAt: STAMP, updatedAt: STAMP, dueAt: '2026-11-25'
    }];
    const tsBox = new TaskToolbox({
      tasks: seed, now: () => STAMP, makeId: () => 'ts_id', baseDate: BASE
    });
    const mcpCore = new mcp.TaskCore(seed, {
      now: () => STAMP, makeId: () => 'mcp_id', baseDate: BASE
    });
    const input = { title: '交报名表', project: '班级群', dueAt: '明天' };
    const tsResult = tsBox.createTask(input);
    const mcpResult = mcpCore.createTask(input);
    expect(mcpResult.duplicate).toBe(tsResult.duplicate).toBe(true);
    expect(mcpResult.matchedBy).toBe(tsResult.matchedBy).toBe('fingerprint');

    const fresh = { title: '完全不同的新任务', project: 'inbox' };
    const tsNew = tsBox.createTask(fresh);
    const mcpNew = mcpCore.createTask(fresh);
    expect(mcpNew.duplicate).toBe(tsNew.duplicate).toBe(false);
    expect(mcpNew.task.dueAt).toBe(tsNew.task.dueAt);
    expect(mcpNew.task.fingerprint).toBe(tsNew.task.fingerprint);
  });
});

describe('本地 MCP stdio server 端到端', () => {
  // 该用例要串行启动两个独立 Node 子进程以验证「跨进程持久化」，
  // Windows 上单进程冷启动约 4 秒，默认 5 秒超时不够，单独放宽到 30 秒。
  it('initialize / tools/list / 建任务去重 / 完成回写 / 状态回读 全链路', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'convo-mcp-'));
    try {
      const first = await runMcp([
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
          name: 'create_task',
          arguments: { title: '交报名表', dueAt: '明天', project: '班级群', quote: '请交报名表', conversationId: 'conv_1' }
        } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: {
          name: 'create_task', arguments: { title: '交报名表', project: '班级群' }
        } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_open_tasks' } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'unknown_tool' } }
      ], dir);

      expect(first.find((item) => item.id === 2)?.result?.tools).toHaveLength(8);
      const created = JSON.parse(textOf(first, 3)).task;
      // MCP 子进程以运行时当天为基准解析「明天」，不能硬编码日期，否则跨零点后必挂。
      expect(created.dueAt).toBe(tsResolveDueDate('明天', new Date()));
      expect(JSON.parse(textOf(first, 4)).duplicate).toBe(true);
      expect(JSON.parse(textOf(first, 5))).toHaveLength(1);
      expect(first.find((item) => item.id === 6)?.result?.content?.[0]?.text).toContain('未知任务工具');

      const second = await runMcp([
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: {
          name: 'complete_task', arguments: { id: created.id }
        } },
        { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'list_completed_tasks' } },
        { jsonrpc: '2.0', id: 9, method: 'tools/call', params: {
          name: 'search_tasks', arguments: { keyword: '报名表' }
        } },
        { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'list_task_projects' } }
      ], dir);
      expect(JSON.parse(textOf(second, 8))[0].id).toBe(created.id);
      expect(JSON.parse(textOf(second, 9))).toHaveLength(1);
      expect(JSON.parse(textOf(second, 10))[0].doneCount).toBe(1);

      const file = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8'));
      expect(file.schemaVersion).toBe(1);
      expect(file.tasks).toHaveLength(1);
      expect(file.tasks[0].status).toBe('done');
      expect(file.tasks[0].source.quote).toBe('请交报名表');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
