import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type MobileTab = 'capture' | 'summary' | 'qa' | 'settings';

const items: Array<{ key: MobileTab; label: string; glyph: string }> = [
  { key: 'capture', label: '采集', glyph: '◎' },
  { key: 'summary', label: '摘要', glyph: '▤' },
  { key: 'qa', label: '问答', glyph: '⌕' },
  { key: 'settings', label: '设置', glyph: '⚙' }
];

interface BottomNavProps {
  active: MobileTab;
  onChange: (tab: MobileTab) => void;
}

export default function BottomNav({ active, onChange }: BottomNavProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.container, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      {items.map((item) => {
        const selected = active === item.key;
        return (
          <Pressable
            key={item.key}
            onPress={() => onChange(item.key)}
            style={[styles.item, selected && styles.itemActive]}
            accessibilityRole="button"
            accessibilityLabel={item.label}
          >
            <Text style={[styles.glyph, selected && styles.glyphActive]}>{item.glyph}</Text>
            <Text style={[styles.label, selected && styles.labelActive]}>{item.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(79,107,255,0.12)',
    backgroundColor: 'rgba(255,255,255,0.94)'
  },
  item: {
    flex: 1,
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    marginHorizontal: 4
  },
  itemActive: {
    backgroundColor: 'rgba(79,107,255,0.10)'
  },
  glyph: {
    fontSize: 18,
    color: '#9CA3AF'
  },
  glyphActive: {
    color: '#4F6BFF'
  },
  label: {
    marginTop: 2,
    fontSize: 11,
    color: '#9CA3AF'
  },
  labelActive: {
    color: '#4F6BFF',
    fontWeight: '600'
  }
});
