import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

interface ConsentSheetProps {
  visible: boolean;
  title: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ConsentSheet({ visible, title, onCancel, onConfirm }: ConsentSheetProps) {
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>确认录音与处理方式</Text>
          <Text style={styles.body}>{title}</Text>
          <Text style={styles.notice}>
            仅在本人主动点击时录音。默认只做采集，转写与摘要在桌面枢纽完成；不会自动发送或上传。
          </Text>
          <View style={styles.actions}>
            <Pressable style={[styles.button, styles.secondary]} onPress={onCancel}>
              <Text style={styles.secondaryText}>取消</Text>
            </Pressable>
            <Pressable style={[styles.button, styles.primary]} onPress={onConfirm}>
              <Text style={styles.primaryText}>确认继续</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: 'rgba(17,24,39,0.32)'
  },
  card: {
    width: '100%',
    borderRadius: 24,
    padding: 22,
    backgroundColor: '#FFFFFF',
    shadowColor: '#4F6BFF',
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 8
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
    color: '#1F2937'
  },
  body: {
    marginTop: 12,
    fontSize: 14,
    color: '#4B5563'
  },
  notice: {
    marginTop: 14,
    borderRadius: 14,
    padding: 12,
    fontSize: 12,
    lineHeight: 19,
    color: '#166534',
    backgroundColor: 'rgba(22,163,74,0.08)'
  },
  actions: {
    marginTop: 20,
    flexDirection: 'row',
    gap: 10
  },
  button: {
    flex: 1,
    minHeight: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  secondary: {
    backgroundColor: '#F6F7FB'
  },
  primary: {
    backgroundColor: '#4F6BFF'
  },
  secondaryText: {
    fontSize: 14,
    color: '#4B5563'
  },
  primaryText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#FFFFFF'
  }
});
