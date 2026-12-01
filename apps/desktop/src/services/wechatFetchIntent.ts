/**
 * 「抓取微信聊天记录」的意图判定。
 *
 * 这是一个会真的读本机微信数据库、写导出目录的动作，必须由用户点按钮确认，
 * 所以只在话说得足够明确时命中；单纯问「微信里谁说过什么」不会触发。
 */
export function looksLikeWeChatFetchCommand(question: string): boolean {
  const text = question.replace(/\s+/g, '');
  if (!text) return false;
  // 删除/清空是另一条确定性路径，不能被当成抓取。
  if (/删除|清空|移入回收站|彻底清除/.test(text)) return false;
  const mentionsWeChat =
    /微信/.test(text) || (/聊天记录/.test(text) && /(抓取|拉取|采集|同步|获取|读取)/.test(text));
  if (!mentionsWeChat) return false;
  const hasAction = /(抓取|拉取|采集|同步|获取|导出|导入|读取)/.test(text);
  if (!hasAction) return false;
  // 只针对磁盘上的导出目录/文件夹做批量导入时，交给批量导入那条路径。
  if (!/微信/.test(text) && /(目录|文件夹|批量)/.test(text)) return false;
  return true;
}

export const WECHAT_FETCH_HINT =
  '我可以打开「抓取微信聊天记录」窗口：先扫描本机会话，按你的分类勾选要保留的聊天对象，选好时间范围后一键导入软件。';
