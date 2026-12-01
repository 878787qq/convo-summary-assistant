import { describe, expect, it } from 'vitest';
import { parseImportPayload } from '../../apps/desktop/src/services/importService';

const UPGRADE_LINK =
  'https://support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate?t=page/common_page__upgrade&text=text001&btn_text=btn_text_0';

const VOIP_XML = [
  '<voipmsg type="VoIPBubbleMsg">',
  '<VoIPBubbleMsg><msg><![CDATA[未应答]]></msg>',
  '<room_type>0</room_type><roomid>518274765056531720</roomid>',
  '<identity><![CDATA[6953354339278849661]]></identity>',
  '<duration>0</duration><business>1</business>',
  '</VoIPBubbleMsg></voipmsg>'
].join('');

function importJson(messages: unknown[]) {
  return parseImportPayload({
    title: '聊天记录',
    text: JSON.stringify({
      metadata: { chat: '易丙君', chat_type: 'private', message_count: messages.length },
      messages
    }),
    sourceType: 'chat-import',
    fileName: '聊天记录.json'
  });
}

describe('通话与转账消息按微信原生样式显示正文', () => {
  it('新版导出：通话 XML 已在导出侧解析，导入后保持干净正文', () => {
    const record = importJson([
      {
        time: '2026-11-27T13:19:08+08:00',
        sender: '易丙君',
        local_type: '50',
        type: '通话',
        content: '视频通话 · 未接听',
        voip: { text: '视频通话 · 未接听', result: '未应答', mode: '视频通话' }
      }
    ]);
    expect(record.segments[0].text).toBe('视频通话 · 未接听');
    expect(record.segments[0].kindLabel).toBe('通话');
    expect(record.segments[0].speaker).toBe('易丙君');
  });

  it('旧版导出：通话正文仍是原始 VoIP XML，导入时压成可读文本', () => {
    const record = importJson([
      {
        time: '2026-11-27T19:47:45+08:00',
        sender: '易丙君',
        local_type: '50',
        type: '通话',
        content: VOIP_XML
      }
    ]);
    const text = record.segments[0].text;
    expect(text).toBe('视频通话 · 未接听');
    expect(text).not.toContain('voipmsg');
    expect(text).not.toContain('roomid');
    expect(text).not.toContain('CDATA');
  });

  it('旧版导出：转账正文里的升级提示与链接被去掉，保留金额', () => {
    const record = importJson([
      {
        time: '2026-11-27T13:19:08+08:00',
        sender: '易丙君',
        local_type: '49',
        type: '转账/收款',
        content: `微信转账 | 收到转账600.00元。如需收钱，请点此升级至最新版本 ${UPGRADE_LINK}`
      }
    ]);
    const text = record.segments[0].text;
    expect(text).toBe('微信转账 | 收到转账600.00元');
    expect(text).not.toContain('升级');
    expect(text).not.toContain('support.weixin.qq.com');
  });

  it('普通正文里偶然出现升级链接也不会被误伤为空消息', () => {
    const record = importJson([
      { time: '2026-11-27T13:20:00+08:00', sender: '易丙君', type: '文本', content: `见 ${UPGRADE_LINK}` }
    ]);
    expect(record.segments[0].text).toBe(`见 ${UPGRADE_LINK}`);
  });

  it('合并转发里的通话 XML 同样被清洗', () => {
    const record = importJson([
      {
        time: '2026-11-27T19:48:00+08:00',
        sender: '我',
        type: '合并转发',
        content: '',
        forwarded_messages: [{ time: '2026-11-27T19:47:45+08:00', sender: '易丙君', type: '通话', content: VOIP_XML }]
      }
    ]);
    expect(record.segments[0].forwardedSegments?.[0].text).toBe('视频通话 · 未接听');
  });
});

describe('名片与转账截图场景', () => {
  const CARD_XML = [
    '<?xml version="1.0"?>',
    '<msg bigheadimgurl="http://wx.qlogo.cn/mmhead/ver_1/abc"',
    ' smallheadimgurl="http://wx.qlogo.cn/mmhead/ver_1/def"',
    ' username="v3_020b3826fd03010000000fae23451f5fbce000005016da9a3dba12f95fb60a0536a1badb6d64fd43c3461ac581670f23d9adcb232890535f044903a7d29193bb59242ad078c819a0f9d973ad614d16940345bfa9173513db2fb5158517e32ff16@stranger"',
    ' nickname="食号阿叔" fullypy="shihaoshu" shortpy="" alias="" imagestatus="3"',
    ' scene="17" province="广西" city="百色" sign="" sex="1"/>'
  ].join('');

  it('名片 XML 压成「昵称 · 个人名片」，不泄露头像 URL / @stranger 账号', () => {
    const record = importJson([
      { time: '2026-11-28T11:31:15+08:00', sender: '韩鑫昊（大宝）', local_type: '42', type: '名片', content: CARD_XML }
    ]);
    const text = record.segments[0].text;
    expect(text).toBe('食号阿叔 · 个人名片');
    expect(text).not.toContain('wx.qlogo');
    expect(text).not.toContain('@stranger');
    expect(text).not.toContain('<?xml');
  });

  it('转账文案带竖线分隔符与全角金额时，仍去掉升级句与链接', () => {
    const record = importJson([
      {
        time: '2026-11-28T12:35:40+08:00', sender: '我', local_type: '49', type: '转账/收款',
        content: `微信转账 | 收到转账 ￥11.00元。如需收钱，请点此升级至最新版本 | ${UPGRADE_LINK}`
      }
    ]);
    const text = record.segments[0].text;
    expect(text).toBe('微信转账 | 收到转账 ￥11.00元');
    expect(text).not.toContain('升级');
    expect(text).not.toContain('support.weixin.qq.com');
  });
});

describe('多层嵌套转发记录', () => {
  it('内层聊天记录映射成 forwardedSegments，可逐层展开', () => {
    const record = importJson([
      {
        time: '2026-11-28T09:00:00+08:00',
        sender: '赵六',
        type: '聊天记录',
        content: '[聊天记录] 2 条',
        forwarded_messages: [
          { time: '2026-11-28T08:00:00+08:00', sender: '王五', type: '文本', content: '外层一句' },
          {
            time: '2026-11-28T08:01:00+08:00', sender: '赵六', type: '聊天记录', content: '[聊天记录] 2 条',
            forwarded_messages: [
              { time: '2026-11-28T07:00:00+08:00', sender: '张三', type: '文本', content: '内层第一句' },
              { time: '2026-11-28T07:01:00+08:00', sender: '李四', type: '文本', content: '内层第二句' }
            ]
          }
        ]
      }
    ]);
    const outer = record.segments[0].forwardedSegments;
    expect(outer).toHaveLength(2);
    expect(outer![0].text).toBe('外层一句');
    const inner = outer![1].forwardedSegments;
    expect(inner).toHaveLength(2);
    expect(inner![0].text).toBe('内层第一句');
    expect(inner![1].speaker).toBe('李四');
  });
});
