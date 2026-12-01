import { Info, ShieldCheck } from 'lucide-react';
import pkg from '../../package.json';
import { glassCardClass } from '@convo/ui';

/**
 * 关于与版本。
 *
 * 0.3.0 明确不启用自动更新：不检查更新、不下载安装包，升级一律手动替换 exe。
 * 这样既不会请求占位更新地址，也不会让用户误以为“点一下就能升级”。
 */
export default function AboutPanel() {
  return (
    <section className={`${glassCardClass} p-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#1F2937]">关于与版本</h2>
          <p className="mt-1 text-xs text-[#9CA3AF]">当前版本 v{pkg.version} · 本地优先的会话整理工具</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#4F6BFF]/8 px-2.5 py-1 text-xs font-medium text-[#4F6BFF]">
          <Info size={13} /> 手动更新
        </span>
      </div>

      <dl className="mt-4 grid gap-2 sm:grid-cols-3">
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">当前版本</dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#1F2937]">v{pkg.version}</dd>
        </div>
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">更新方式</dt>
          <dd className="mt-0.5 text-sm font-semibold text-[#1F2937]">手动替换 exe</dd>
        </div>
        <div className="rounded-xl bg-white/60 px-3 py-2.5">
          <dt className="text-[11px] text-[#9CA3AF]">自动更新</dt>
          <dd className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-[#B45309]">
            <ShieldCheck size={14} /> 未启用
          </dd>
        </div>
      </dl>

      <p className="mt-4 text-sm leading-6 text-[#4B5563]">
        当前版本 {pkg.version}，不提供自动更新。升级请从指定渠道获取新的{' '}
        <span className="font-medium text-[#1F2937]">convo-summary-assistant.exe</span>
        ，关闭软件后覆盖原文件即可。
      </p>
      <p className="mt-2 text-xs leading-5 text-[#9CA3AF]">
        替换前建议先备份旧 exe；如需校验文件完整性，请比对发布记录中的 SHA256。
      </p>
    </section>
  );
}
