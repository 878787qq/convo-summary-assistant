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
  /** 当前目录来源：设置页固化 / 环境变量 / 默认。 */
  modelDirSource?: AsrModelDirSource;
  modelDirDefault?: string;
  depsReady: boolean;
  ffmpegReady: boolean;
  modelReady: boolean;
  ready: boolean;
}

export type AsrModelDirSource = 'config' | 'env' | 'default';

/** 模型目录设置的落盘状态：配置写在 %APPDATA%/Convo Insight/asr-config.json。 */
export interface AsrSettings {
  modelDir: string;
  defaultModelDir: string;
  /** 设置页里固化的目录，空串表示没配过。 */
  configuredDir: string;
  /** 环境变量覆盖值，空串表示没有。 */
  envOverride: string;
  source: AsrModelDirSource;
  configPath: string;
  exists: boolean;
  writable: boolean;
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

/** 当前生效的模型目录及其来源（设置页固化 / 环境变量 / 默认）。 */
export async function asrSettings(): Promise<AsrSettings> {
  return invoke<AsrSettings>('asr_settings');
}

/**
 * 把模型目录固化进配置文件。传空串或 null 表示恢复默认目录。
 * 目录不存在会被创建，并做一次写入探测，只读目录当场报错。
 */
export async function asrSetModelDir(dir: string | null): Promise<AsrSettings> {
  return invoke<AsrSettings>('asr_set_model_dir', { dir: dir && dir.trim() ? dir.trim() : null });
}

/** 在资源管理器里打开模型目录；目录不存在时先建出来。 */
export async function openAsrModelDir(path: string): Promise<string> {
  return invoke<string>('open_local_path', { path });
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

/**
 * 把前端解码好的音频写成 staging 临时文件，返回可交给 runAsr 的路径。
 * 微信语音在界面上是用 WASM 解成 WAV 的，前端没有文件系统写权限，
 * 所以由 Rust 落到 staging 目录；这些文件能被「清理临时文件」一并清掉。
 */
export async function asrWriteTempAudio(base64: string, ext = 'wav'): Promise<string> {
  return invoke('asr_write_temp_audio', { base64, ext });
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
    ASR_INVALID_OUTPUT: '转写结果格式异常，已拒绝进入摘要。',
    ASR_DIR_EMPTY: '模型目录不能为空。要回到默认位置请点「恢复默认」。',
    ASR_DIR_NOT_ABSOLUTE: '请填写完整的绝对路径，例如 D:\\ConvoData\\asr-models。',
    ASR_DIR_IS_FILE: '这个路径是一个文件，模型目录需要填文件夹。',
    ASR_DIR_MKDIR_FAILED: '无法创建这个目录，请检查盘符是否存在、是否有权限。',
    ASR_DIR_NOT_WRITABLE: '这个目录不可写，模型下载会失败，请换一个目录。',
    ASR_CONFIG_WRITE_FAILED: '配置保存失败，请检查用户配置目录是否可写。'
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
