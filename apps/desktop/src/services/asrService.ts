/**
 * 本地语音转写的前端入口。
 *
 * 真正的模型推理在隔离 venv 的 Python 子进程里，Rust 负责 ffmpeg 预处理、
 * 取消和进度事件。这里只做命令封装与错误文案，不接触音频内容以外的任何数据。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isDesktopRuntime } from './wechatExport';

/** 与 Rust 侧 `ASR_PROGRESS_EVENT` 必须一致。 */
export const ASR_PROGRESS_EVENT = 'asr-progress';

export interface AsrEnvironment {
  python: string;
  script: string;
  ffmpeg: string;
  model: string;
  modelDir: string;
  depsReady: boolean;
  ffmpegReady: boolean;
  modelReady: boolean;
  ready: boolean;
}

export interface AsrProgress {
  taskId: string;
  phase: 'preparing' | 'transcribing' | 'done' | 'cancelled';
  percent: number;
  processed: number;
  total: number;
  message: string;
}

export interface AsrSegment {
  id: string;
  /** 启发式标签（A/B/C/D）或用户校对后的姓名。 */
  speaker: string;
  speakerSource?: string;
  turnId?: string;
  text: string;
  start: number;
  end: number;
}

export interface AsrPreparedAudio {
  path: string;
  durationSec: number;
  reused: boolean;
  sourceBytes: number;
}

export interface AsrResult {
  status: 'ok';
  taskId: string;
  engine: string;
  model: string;
  durationSec: number;
  segments: AsrSegment[];
}

export async function asrEnvironment(): Promise<AsrEnvironment> {
  return invoke<AsrEnvironment>('asr_environment');
}

export async function asrPrepareModel(model?: string): Promise<{
  status: string;
  model: string;
  prepared: boolean;
}> {
  return invoke('asr_prepare_model', { model: model ?? null });
}

/** 把源音频转成 16 kHz 单声道 WAV；返回的是 staging 缓存路径。 */
export async function asrPrepareAudio(path: string): Promise<AsrPreparedAudio> {
  return invoke('asr_prepare_audio', { path });
}

export async function runAsr(
  path: string,
  options: { model?: string; language?: string } = {}
): Promise<AsrResult> {
  return invoke('run_asr', {
    audioPath: path,
    model: options.model ?? null,
    language: options.language ?? null
  });
}

export async function cancelAsr(): Promise<{ status: string; cancelled: boolean }> {
  return invoke('asr_cancel');
}

/** 只清理预处理缓存，绝不删除用户原始录音。 */
export async function cleanAsrTemp(): Promise<{ status: string; removed: number }> {
  return invoke('asr_clean_temp');
}

export async function onAsrProgress(handler: (progress: AsrProgress) => void): Promise<UnlistenFn> {
  if (!isDesktopRuntime()) return () => {};
  return listen<AsrProgress>(ASR_PROGRESS_EVENT, (event) => handler(event.payload));
}

/** 把 Rust/Python 的错误码转成用户能看懂的提示。 */
export function describeAsrError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const code = raw.split(':')[0];
  const messages: Record<string, string> = {
    ASR_MODEL_MISSING: '本地模型尚未下载。请先点「下载模型」，或把模型放到设置里显示的目录。',
    ASR_DEPENDENCY_MISSING: '转写环境缺少依赖，请重新安装 ASR 运行环境。',
    ASR_FFMPEG_MISSING: '没有找到随包 ffmpeg，无法预处理音频。请重新安装完整版。',
    ASR_FORMAT_UNSUPPORTED: '这个格式无法转写。微信 SILK 语音请先转成 mp3/m4a/wav。',
    ASR_AUDIO_MISSING: '音频文件不存在或已被移动，请重新选择。',
    ASR_AUDIO_TOO_LARGE: '音频超过 500 MB 上限，请先剪短或压缩。',
    ASR_PREPARE_FAILED: '音频预处理失败，文件可能损坏或不是有效音频。',
    ASR_BUSY: '已有转写任务在运行，请先等待或取消。',
    ASR_CANCELLED: '已取消转写。',
    ASR_TIMEOUT: '转写超过 2 小时上限，已自动停止。',
    ASR_PROCESS_FAILED: '转写进程异常退出，请重试。',
    ASR_INVALID_OUTPUT: '转写结果格式异常，已拒绝进入摘要。'
  };
  return messages[code] ?? raw;
}

export function formatAsrTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}
