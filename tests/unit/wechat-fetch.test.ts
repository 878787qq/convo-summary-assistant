import { describe, expect, it } from 'vitest';
import {
  addCategory,
  assignChat,
  categoryOf,
  defaultPrefs,
  groupChats,
  removeCategory,
  renameCategory
} from '../../apps/desktop/src/services/wechatFetchCategories';
import { looksLikeWeChatFetchCommand } from '../../apps/desktop/src/services/wechatFetchIntent';
import { fetchProgress } from '../../apps/desktop/src/services/wechatFetchProgress';
import type { ChatInfo } from '../../apps/desktop/src/services/wechatExport';

function chat(username: string, name: string, type: 'group' | 'private'): ChatInfo {
  return { username, name, type };
}

const chats = [
  chat('wxid_lizong', '川香阁火锅-李总', 'private'),
  chat('123@chatroom', '鲜又多采购群', 'group'),
  chat('wxid_wang', '鲜又多生鲜超市-王采购', 'private')
];

describe('抓取窗口：分类', () => {
  it('默认按群聊/好友自动归类', () => {
    const prefs = defaultPrefs();
    expect(categoryOf(chats[0], prefs)).toBe('好友');
    expect(categoryOf(chats[1], prefs)).toBe('群聊');
    const groups = groupChats(chats, prefs);
    expect(groups.find((group) => group.name === '群聊')?.chats).toHaveLength(1);
    expect(groups.find((group) => group.name === '好友')?.chats).toHaveLength(2);
  });

  it('把会话移到自建分类，分类会记住', () => {
    let prefs = addCategory(defaultPrefs(), '客户');
    prefs = assignChat(prefs, 'wxid_lizong', '客户');
    expect(categoryOf(chats[0], prefs)).toBe('客户');
    expect(prefs.overrides.wxid_lizong).toBe('客户');
    // 其余好友仍在默认分类
    expect(categoryOf(chats[2], prefs)).toBe('好友');
  });

  it('重命名默认分类后，自动归类跟着用新名字', () => {
    let prefs = renameCategory(defaultPrefs(), '好友', '个人');
    prefs = assignChat(prefs, 'wxid_wang', '群聊');
    expect(prefs.defaults.private).toBe('个人');
    expect(categoryOf(chats[0], prefs)).toBe('个人');
    expect(categoryOf(chats[2], prefs)).toBe('群聊');
    expect(groupChats(chats, prefs).map((group) => group.name)).toEqual(['群聊', '个人']);
  });

  it('重命名自定义分类会同步覆盖值', () => {
    let prefs = addCategory(defaultPrefs(), '客户');
    prefs = assignChat(prefs, 'wxid_lizong', '客户');
    prefs = renameCategory(prefs, '客户', '门店客户');
    expect(prefs.overrides.wxid_lizong).toBe('门店客户');
    expect(categoryOf(chats[0], prefs)).toBe('门店客户');
  });

  it('默认分类不能删除，自建分类删除后会话回到自动归类', () => {
    const base = addCategory(defaultPrefs(), '客户');
    expect(removeCategory(base, '好友')).toBe(base);
    const assigned = assignChat(base, 'wxid_lizong', '客户');
    const removed = removeCategory(assigned, '客户');
    expect(removed.categories).not.toContain('客户');
    expect(removed.overrides.wxid_lizong).toBeUndefined();
    expect(categoryOf(chats[0], removed)).toBe('好友');
  });

  it('同名分类不会被重复创建', () => {
    const prefs = addCategory(defaultPrefs(), '客户');
    expect(addCategory(prefs, '客户')).toBe(prefs);
    expect(addCategory(prefs, '   ')).toBe(prefs);
  });
});

describe('抓取指令：只在明确要抓取时命中', () => {
  it('识别明确的抓取说法', () => {
    expect(looksLikeWeChatFetchCommand('帮我抓取微信聊天记录')).toBe(true);
    expect(looksLikeWeChatFetchCommand('把微信聊天记录同步进来')).toBe(true);
    expect(looksLikeWeChatFetchCommand('导入一下微信聊天记录')).toBe(true);
    expect(looksLikeWeChatFetchCommand('从本机拉取微信记录并导入软件')).toBe(true);
  });

  it('提问聊天内容不会被当成抓取', () => {
    expect(looksLikeWeChatFetchCommand('微信里上周谁说过送货时间')).toBe(false);
    expect(looksLikeWeChatFetchCommand('川香阁的货品清单帮我列一下')).toBe(false);
  });

  it('删除、批量导入目录走各自已有的确定性路径', () => {
    expect(looksLikeWeChatFetchCommand('删除微信聊天记录')).toBe(false);
    expect(looksLikeWeChatFetchCommand('批量导入这些目录')).toBe(false);
    expect(looksLikeWeChatFetchCommand('导入聊天记录文件夹')).toBe(false);
  });
});


describe('抓取进度', () => {
  it('导出算一步，每个会话导入各算一步', () => {
    const view = fetchProgress({
      totalChats: 3,
      exportReady: false,
      states: ['pending', 'pending', 'pending']
    });
    expect(view).toEqual({ total: 4, finished: 0, percent: 0 });
    const exporting = fetchProgress({
      totalChats: 3,
      exportReady: true,
      states: ['done', 'running', 'pending']
    });
    expect(exporting).toEqual({ total: 4, finished: 2, percent: 50 });
  });

  it('全部完成拉满 100%，失败也计入已完成步骤', () => {
    const view = fetchProgress({
      totalChats: 2,
      exportReady: true,
      states: ['done', 'failed'],
      finished: true
    });
    expect(view.percent).toBe(100);
  });
});
