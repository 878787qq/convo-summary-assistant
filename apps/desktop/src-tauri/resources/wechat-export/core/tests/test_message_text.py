"""仅用合成 XML 验证系统消息模板、引用消息署名与群公告正文的解析。"""
import json

import appmsg
import export_wechat as target
import message


SYSMSG_TEMPLATE = """<sysmsg type="sysmsgtemplate">
  <sysmsgtemplate>
    <content_template type="tmpl_type_profile">
      <plain><![CDATA[]]></plain>
      <template><![CDATA["$username$"修改群名为“$remark$”]]></template>
      <link_list>
        <link name="username" type="link_profile">
          <memberlist><member>
            <username><![CDATA[wxid_synthetic_001]]></username>
            <nickname><![CDATA[合成成员甲]]></nickname>
          </member></memberlist>
        </link>
        <link name="remark" type="link_plain">
          <plain><![CDATA[合成群名乙]]></plain>
        </link>
      </link_list>
    </content_template>
  </sysmsgtemplate>
</sysmsg>"""


QUOTE_XML = """<?xml version="1.0"?>
<msg>
  <appmsg appid="" sdkver="0">
    <title>合成回复</title>
    <type>57</type>
    <refermsg>
      <type>1</type>
      <fromusr>10000000001@chatroom</fromusr>
      <chatusr>wxid_synthetic_002</chatusr>
      <displayname>合成旧昵称</displayname>
      <content>合成被引用内容</content>
    </refermsg>
  </appmsg>
  <fromusername>wxid_synthetic_003</fromusername>
</msg>"""


VOIP_XML = """<voipmsg type="VoIPBubbleMsg">
<VoIPBubbleMsg>
  <msg><![CDATA[未应答]]></msg>
  <room_type>0</room_type>
  <roomid>518274765056531720</roomid>
  <identity><![CDATA[6953354339278849661]]></identity>
  <duration>0</duration>
  <business>1</business>
  <caller_memberid>0</caller_memberid>
  <callee_memberid>1</callee_memberid>
</VoIPBubbleMsg></voipmsg>"""

PAYMENT_XML = """<?xml version="1.0"?>
<msg>
  <appmsg appid="" sdkver="0">
    <title>微信转账</title>
    <des>收到转账600.00元。如需收钱，请点此升级至最新版本 https://support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate?t=page/common_page__upgrade</des>
    <type>2000</type>
    <feedesc>收到转账600.00元。如需收钱，请点此升级至最新版本</feedesc>
    <url>https://support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate?t=page/common_page__upgrade</url>
  </appmsg>
</msg>"""

NOTICE_XML = """<?xml version="1.0"?>
<msg>
  <appmsg appid="" sdkver="0">
    <type>87</type>
    <url>https://support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate?t=page/common_page__upgrade&amp;btn_text=btn_text_0&amp;text=text008</url>
    <announcement><![CDATA[<group_notice_item type="18">
  <datalist count="2">
    <dataitem datatype="8" htmlid="WeNoteHtmlFile">
      <cdn_dataurl>http://cdn.example.invalid/download?m=synthetic&amp;filekey=SYNTHETIC_KEY</cdn_dataurl>
    </dataitem>
    <dataitem datatype="1" htmlid="-1">
      <datadesc>合成公告正文</datadesc>
    </dataitem>
  </datalist>
</group_notice_item>]]></announcement>
    <textannouncement><![CDATA[合成公告正文]]></textannouncement>
  </appmsg>
</msg>"""


def test_voip_xml_is_readable_without_identifiers():
    parsed = message.parse_voip_message(VOIP_XML)
    assert parsed["text"] == "视频通话 · 未接听"
    assert parsed["mode"] == "视频通话"
    for marker in ("roomid", "identity", "518274765056531720", "CDATA"):
        assert marker not in json.dumps(parsed, ensure_ascii=False)


def test_voip_xml_with_answer_and_duration_keeps_status():
    payload = VOIP_XML.replace("<![CDATA[未应答]]>", "<![CDATA[已在其它设备接听]]>").replace(
        "<duration>0</duration>", "<duration>95</duration>"
    )
    parsed = message.parse_voip_message(payload)
    assert parsed["text"] == "视频通话 · 已在其它设备接听 · 1分35秒"


def test_payment_card_drops_upgrade_hint_and_url():
    card = appmsg.parse_app_message(PAYMENT_XML, 2000)
    assert card["kind"] == "payment"
    assert card["summary"] == "微信转账 | 收到转账600.00元"
    for marker in ("support.weixin.qq.com", "升级至最新版本", "升级"):
        assert marker not in json.dumps(card, ensure_ascii=False)


def test_payment_card_without_feedesc_still_drops_upgrade_tail():
    """真实转账卡片的升级文案常只在 <des> 里，且后面直接跟升级 URL。"""
    payload = PAYMENT_XML.replace(
        "    <feedesc>收到转账600.00元。如需收钱，请点此升级至最新版本</feedesc>\n", ""
    )
    card = appmsg.parse_app_message(payload, 2000)
    assert card["summary"] == "微信转账 | 收到转账600.00元"
    assert "support.weixin.qq.com" not in json.dumps(card, ensure_ascii=False)


def test_format_message_never_leaks_raw_voip_xml_or_upgrade_link():
    call = target.format_message(synthetic_row(50, VOIP_XML), "wxid_self", "synthetic.db")
    assert call["type"] == "通话"
    assert call["content"] == "视频通话 · 未接听"
    assert "<voipmsg" not in json.dumps(call, ensure_ascii=False)

    payment = target.format_message(synthetic_row(49, PAYMENT_XML), "wxid_self", "synthetic.db")
    assert payment["type"] == "转账/收款"
    assert payment["content"] == "微信转账 | 收到转账600.00元"
    assert "support.weixin.qq.com" not in json.dumps(payment, ensure_ascii=False)


def test_sysmsg_template_dollar_variables_are_expanded():
    parsed = message.parse_system_message(SYSMSG_TEMPLATE)
    assert parsed["text"] == '"合成成员甲"修改群名为“合成群名乙”'
    assert parsed["event"] == "group_rename"
    assert parsed["label"] == "修改群名"
    assert "$" not in parsed["text"]


def test_sysmsg_template_brace_form_still_works():
    payload = """<sysmsg type="sysmsgtemplate"><sysmsgtemplate><content_template>
      <template><![CDATA[${who}加入了群聊]]></template>
      <link_list><link name="who" type="link_plain">
        <plain><![CDATA[合成成员丙]]></plain>
      </link></link_list>
    </content_template></sysmsgtemplate></sysmsg>"""
    assert message.parse_system_message(payload)["text"] == "合成成员丙加入了群聊"


def test_sysmsg_template_unknown_variable_is_kept_verbatim():
    payload = """<sysmsg type="sysmsgtemplate"><sysmsgtemplate><content_template>
      <template><![CDATA[$unknown$ / ${unknown}]]></template>
    </content_template></sysmsgtemplate></sysmsg>"""
    assert message.parse_system_message(payload)["text"] == "$unknown$ / ${unknown}"


def test_quote_uses_displayname_not_group_chat_id():
    card = appmsg.parse_app_message(QUOTE_XML, 57)
    assert card["quoted_sender"] == "合成旧昵称"
    assert card["quoted_content"] == "合成被引用内容"
    assert card["quoted_type"] == 1
    assert "@chatroom" not in json.dumps(card, ensure_ascii=False)


def test_quote_keeps_both_current_remark_and_original_displayname():
    card = appmsg.parse_app_message(
        QUOTE_XML, 57,
        name_resolver=lambda username: {
            "wxid_synthetic_002": "合成备注名"
        }.get(username, username),
    )
    assert card["quoted_sender"] == "合成备注名（当时：合成旧昵称）"
    assert "@chatroom" not in card["summary"]


def test_quote_without_resolver_or_displayname_never_exposes_group_id():
    payload = """<msg><appmsg><title>合成回复</title><type>57</type>
      <refermsg><type>1</type><fromusr>10000000001@chatroom</fromusr>
      <content>合成被引用内容</content></refermsg></appmsg></msg>"""
    card = appmsg.parse_app_message(
        payload, 57, name_resolver=lambda username: username
    )
    assert card["quoted_sender"] == ""
    assert "@chatroom" not in json.dumps(card, ensure_ascii=False)


def test_group_notice_uses_textannouncement_and_drops_upgrade_url():
    card = appmsg.parse_app_message(NOTICE_XML, 87)
    assert card["kind"] == "group_notice"
    assert card["summary"] == "群公告 | 合成公告正文"
    for marker in ("support.weixin.qq.com", "cdn.example.invalid", "SYNTHETIC_KEY", "filekey"):
        assert marker not in json.dumps(card, ensure_ascii=False)


def test_group_notice_falls_back_to_announcement_datadesc():
    payload = NOTICE_XML.replace(
        '<textannouncement><![CDATA[合成公告正文]]></textannouncement>', ""
    )
    card = appmsg.parse_app_message(payload, 87)
    assert card["description"] == "合成公告正文"
    assert "合成公告正文" in card["summary"]
    assert "cdn.example.invalid" not in json.dumps(card, ensure_ascii=False)


def synthetic_row(local_type, payload, sender="wxid_synthetic_003"):
    return {
        "local_id": 21,
        "server_id": 21,
        "create_time": 1794240125,
        "local_type": local_type,
        "real_sender_id": 3,
        "sender_username": sender,
        "message_content": payload,
    }


def test_format_message_end_to_end_for_all_three_shapes():
    contacts = {
        "wxid_synthetic_002": {"remark": "合成备注名"},
        "wxid_synthetic_003": {"remark": "合成发言人"},
    }

    system = target.format_message(
        synthetic_row(10000, SYSMSG_TEMPLATE, sender=""), "wxid_self", "synthetic.db", contacts
    )
    assert system["type"] == "修改群名"
    assert system["content"] == '"合成成员甲"修改群名为“合成群名乙”'

    quote = target.format_message(
        synthetic_row(49, QUOTE_XML), "wxid_self", "synthetic.db", contacts
    )
    assert quote["type"] == "引用消息"
    assert quote["app_message"]["quoted_sender"] == "合成备注名（当时：合成旧昵称）"
    assert "@chatroom" not in json.dumps(quote, ensure_ascii=False)

    notice = target.format_message(
        synthetic_row(49, NOTICE_XML), "wxid_self", "synthetic.db", contacts
    )
    assert notice["type"] == "群公告"
    assert notice["content"] == "群公告 | 合成公告正文"
    assert "support.weixin.qq.com" not in json.dumps(notice, ensure_ascii=False)


def test_system_message_is_explicitly_marked_and_has_no_unresolved_sender():
    """系统提示没有发送人是微信的数据形态，不能算作「发送方解析失败」。"""
    system = target.format_message(
        synthetic_row(10000, SYSMSG_TEMPLATE, sender=""), "wxid_self", "synthetic.db"
    )
    assert system["is_system"] is True
    assert system["system_event"] == "group_rename"
    assert system["sender"] == "系统"
    assert system["sender_username"] == ""
    assert system["content"] == '"合成成员甲"修改群名为“合成群名乙”'
    assert target.count_unresolved_senders([system]) == 0


def test_recall_message_is_marked_system():
    recall = target.format_message(
        synthetic_row(10002, '"合成成员甲" 撤回了一条消息', sender=""),
        "wxid_self", "synthetic.db",
    )
    assert recall["is_system"] is True
    assert recall["system_event"] == "recall"
    assert recall["type"] == "撤回"
    assert recall["sender"] == "系统"
    assert target.count_unresolved_senders([recall]) == 0


def test_count_unresolved_senders_still_counts_real_member_failures():
    member = target.format_message(
        synthetic_row(1, "合成正文", sender=""), "wxid_self", "synthetic.db"
    )
    assert member["sender"] == "未解析的发送方"
    assert target.count_unresolved_senders([member]) == 1
    assert target.count_unresolved_senders([member, member]) == 2


def test_count_unresolved_senders_accepts_legacy_export_without_is_system_flag():
    """旧导出没有 is_system 字段，但 sender=系统 也应被排除，避免历史文件误报。"""
    legacy = {"sender": "系统", "sender_username": "", "type": "修改群名", "content": "合成提示"}
    unresolved = {"sender": "未解析的发送方", "sender_username": "", "type": "文本", "content": "合成正文"}
    assert target.count_unresolved_senders([legacy, unresolved]) == 1


def test_mixed_export_counts_only_member_messages():
    system = target.format_message(
        synthetic_row(10000, SYSMSG_TEMPLATE, sender=""), "wxid_self", "synthetic.db"
    )
    recall = target.format_message(
        synthetic_row(10002, '"合成成员甲" 撤回了一条消息', sender=""),
        "wxid_self", "synthetic.db",
    )
    member = target.format_message(
        synthetic_row(1, "合成正文", sender="wxid_synthetic_003"), "wxid_self", "synthetic.db"
    )
    assert target.count_unresolved_senders([system, system, system, recall, member]) == 0


PAT_TEXT = '“鞋子会飞” 拍了拍 “李琪骏（熊大）” 说请我喝百香果'


def test_is_pat_message_detects_quoted_pat_body():
    assert message.is_pat_message(PAT_TEXT) is True
    assert message.is_pat_message('“甲” 拍了拍 “乙”') is True
    assert message.is_pat_message('合成正文') is False
    assert message.is_pat_message(None) is False


def test_format_message_pat_as_appmsg_is_system_not_unresolved_sender():
    """微信 4.x 把拍一拍存成 local_type=49 卡片；不得误报为未解析发送方。"""
    item = target.format_message(synthetic_row(49, PAT_TEXT, sender=""), "wxid_self", "synthetic.db")
    assert item["is_system"] is True
    assert item["system_event"] == "pat"
    assert item["sender"] == "系统"
    assert item["type"] == "拍一拍"
    assert "拍了拍" in item["content"]
    assert "app_message" not in item
    assert target.count_unresolved_senders([item]) == 0


CARD_XML = (
    '<?xml version="1.0"?><msg bigheadimgurl="http://wx.qlogo.cn/mmhead/ver_1/abc"'
    ' username="v3_020b3826fd03010000000fae@stranger" nickname="食号阿叔"'
    ' fullypy="shihaoshu" alias="" imagestatus="3" scene="17" province="广西" city="百色" sex="1"/>'
)


def test_parse_contact_card_readable_without_materials():
    card = message.parse_contact_card(CARD_XML)
    assert card["nickname"] == "食号阿叔"
    assert card["text"] == "食号阿叔 · 个人名片"
    assert "wx.qlogo" not in card["text"]
    assert "@stranger" not in card["text"]


def test_format_message_card_type_42_is_readable():
    item = target.format_message(
        synthetic_row(42, CARD_XML, sender="wxid_other"), "wxid_self", "synthetic.db"
    )
    assert item["type"] == "名片"
    assert item["content"] == "食号阿叔 · 个人名片"
    assert item.get("contact_card", {}).get("nickname") == "食号阿叔"
    assert "wx.qlogo" not in item["content"]
