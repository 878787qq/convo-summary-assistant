/** 调用 Rust 侧生成 .docx / .pdf / .png；不涉及任何打印机。 */
import { invoke } from '@tauri-apps/api/core';
import { isDesktopRuntime } from './wechatExport';
import type { GoodsDocxModel } from './goodsPrint';

export interface GoodsExportResult {
  path: string;
  directory: string;
  fileName: string;
  format: string;
  bytes: number;
  /** 是否已用系统默认程序打开（打开失败不影响文件本身）。 */
  opened: boolean;
}

/** 输出图片时的截图尺寸：宽度 = 纸张宽，高度 = 清单内容高（都是 CSS 像素）。 */
export interface GoodsImageSpec {
  widthPx: number;
  heightPx: number;
  /** 2 = 高清（默认），1 = 普通；打印用 2 才够清晰。 */
  scale: number;
}

export interface GoodsExportRequest {
  format: 'docx' | 'pdf' | 'image';
  fileName: string;
  /** 留空时 Rust 侧回退到默认目录。 */
  outputDir?: string;
  docx: GoodsDocxModel;
  html: string;
  image?: GoodsImageSpec;
}

export async function exportGoodsList(request: GoodsExportRequest): Promise<GoodsExportResult> {
  if (!isDesktopRuntime()) throw new Error('导出货品清单只在桌面客户端可用');
  return invoke<GoodsExportResult>('export_goods_list', { request });
}

/** 打印界面里「保存位置」的默认值，避免前端硬编码用户目录。 */
export async function getGoodsDefaultOutputDir(): Promise<string> {
  if (!isDesktopRuntime()) return '';
  return invoke<string>('goods_default_output_dir');
}

/** 用系统默认程序打开已生成的文件；只接受真实存在的绝对路径。 */
export async function openGoodsPath(path: string): Promise<string> {
  if (!isDesktopRuntime()) throw new Error('打开本机文件只在桌面客户端可用');
  return invoke<string>('open_local_path', { path });
}
