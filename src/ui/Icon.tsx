import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps, ReactNode } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

export type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

/** The app's icons. They are drawn from a font, so they take any size and color, unlike emoji. */
export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color: string }) {
  return <MaterialCommunityIcons name={name} size={size} color={color} accessible={false} />;
}

/** A line of text with an icon in front of it. */
export function IconText({
  icon,
  color,
  size,
  iconColor,
  style,
  textStyle,
  children,
}: {
  icon: IconName;
  /** The icon's color. */
  color: string;
  /** The icon's size. Defaults to the text's font size. */
  size?: number;
  iconColor?: string;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  children: ReactNode;
}) {
  const fontSize = StyleSheet.flatten(textStyle)?.fontSize ?? 18;
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, style]}>
      <Icon name={icon} size={size ?? Math.round(fontSize * 1.1)} color={iconColor ?? color} />
      <Text style={[{ flexShrink: 1 }, textStyle]}>{children}</Text>
    </View>
  );
}
