import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  type ImageSourcePropType,
  type ImageStyle,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { BRAND_COLORS, RUSHY_TOKEN_STATES } from '../generated/brandTokens';

export type RushyState =
  | 'hero'
  | 'loading'
  | 'searching'
  | 'upcoming'
  | 'active'
  | 'completed'
  | 'empty'
  | 'not-found'
  | 'offline'
  | 'invite'
  | 'expenses';

export const RUSHY_ASSETS: Record<RushyState, ImageSourcePropType> = {
  hero: require('../../assets/brand/rushy-hero.png'),
  loading: require('../../assets/brand/rushy-loading.png'),
  searching: require('../../assets/brand/rushy-searching.png'),
  upcoming: require('../../assets/brand/rushy-upcoming.png'),
  active: require('../../assets/brand/rushy-active.png'),
  completed: require('../../assets/brand/rushy-completed.png'),
  empty: require('../../assets/brand/rushy-empty.png'),
  'not-found': require('../../assets/brand/rushy-not-found.png'),
  offline: require('../../assets/brand/rushy-offline.png'),
  invite: require('../../assets/brand/rushy-invite.png'),
  expenses: require('../../assets/brand/rushy-expenses.png'),
};

export const RUSHY_META: Record<RushyState, { alt: string; copy: string }> = {
  hero: {
    alt: 'Rushy, la mascotte officielle de PubRush',
    copy: 'Organise • Vis • Partage tes barathons',
  },
  ...RUSHY_TOKEN_STATES,
};

export type RushyAnimation = 'none' | 'bob' | 'float' | 'cheer';

export function Rushy({
  state,
  size = 96,
  animate = 'none',
  decorative = false,
  style,
}: {
  state: RushyState;
  size?: number;
  animate?: RushyAnimation;
  decorative?: boolean;
  style?: StyleProp<ImageStyle>;
}) {
  const translateY = useRef(new Animated.Value(0)).current;
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {
        // Leave default false if unavailable.
      });

    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        if (mounted) setReduceMotion(Boolean(enabled));
      }
    );

    return () => {
      mounted = false;
      subscription?.remove();
    };
  }, []);

  useEffect(() => {
    if (animate === 'none' || reduceMotion) {
      translateY.setValue(0);
      return;
    }
    const distance = animate === 'cheer' ? -8 : animate === 'float' ? -5 : -3;
    const duration = animate === 'cheer' ? 550 : animate === 'float' ? 1400 : 750;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(translateY, {
          toValue: distance,
          duration,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(translateY, {
          toValue: 0,
          duration,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();

    return () => {
      loop.stop();
      translateY.setValue(0);
    };
  }, [animate, reduceMotion, translateY]);

  const img = (
    <Image
      source={RUSHY_ASSETS[state]}
      accessible={!decorative}
      accessibilityLabel={decorative ? undefined : RUSHY_META[state].alt}
      resizeMode="contain"
      style={[{ width: size, height: size }, style]}
    />
  );

  if (animate === 'none' || reduceMotion) return img;
  return <Animated.View style={{ transform: [{ translateY }] }}>{img}</Animated.View>;
}

export function RushyBanner({
  state,
  message,
  size = 64,
  animate = 'none',
  style,
}: {
  state: RushyState;
  message?: string;
  size?: number;
  animate?: RushyAnimation;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.banner, style]}>
      <Rushy state={state} size={size} animate={animate} decorative />
      <Text style={styles.copy}>{message ?? RUSHY_META[state].copy}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 16,
    paddingHorizontal: 16,
  },
  copy: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    color: BRAND_COLORS.gray,
  },
});
