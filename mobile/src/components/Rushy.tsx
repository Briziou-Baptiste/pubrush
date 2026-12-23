import { useEffect, useRef } from 'react';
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
import { BrandColors } from '@/constants/theme';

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
  loading: {
    alt: 'Rushy court en regardant sa montre',
    copy: 'Rushy prépare la suite…',
  },
  searching: {
    alt: 'Rushy consulte une carte avec un repère rose',
    copy: 'On repère les meilleurs spots autour de toi.',
  },
  upcoming: {
    alt: 'Rushy porte sa casquette rose et son sac violet',
    copy: 'Tout est prêt pour le départ !',
  },
  active: {
    alt: 'Rushy court à toute allure avec ses lunettes de soleil',
    copy: 'C’est parti ! Profite de chaque étape.',
  },
  completed: {
    alt: 'Rushy saute de joie en levant son verre',
    copy: 'Bravo, barathon terminé !',
  },
  empty: {
    alt: 'Rushy fait une sieste sur un pouf violet',
    copy: 'Rushy s’ennuie un peu… Lance un barathon !',
  },
  'not-found': {
    alt: 'Rushy hésite devant un panneau 404',
    copy: 'Oups, cette étape est introuvable.',
  },
  offline: {
    alt: 'Rushy regarde son téléphone hors ligne',
    copy: 'Connexion perdue. Rushy garde le cap dès qu’elle revient.',
  },
  invite: {
    alt: 'Rushy fait signe de la main pour inviter ses amis',
    copy: 'Ramène ta bande, la soirée commence ici !',
  },
  expenses: {
    alt: 'Rushy pointe une calculatrice violette affichant le symbole euro',
    copy: 'Les comptes sont clairs, sans prise de tête.',
  },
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

  useEffect(() => {
    if (animate === 'none') {
      translateY.setValue(0);
      return;
    }
    let mounted = true;
    let loop: Animated.CompositeAnimation | null = null;

    AccessibilityInfo.isReduceMotionEnabled()
      .then((reduced) => {
        if (!mounted || reduced) return;
        const distance = animate === 'cheer' ? -8 : animate === 'float' ? -5 : -3;
        const duration = animate === 'cheer' ? 550 : animate === 'float' ? 1400 : 750;
        loop = Animated.loop(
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
      })
      .catch(() => {
        // Leave static if accessibility query fails.
      });

    return () => {
      mounted = false;
      loop?.stop();
    };
  }, [animate, translateY]);

  const img = (
    <Image
      source={RUSHY_ASSETS[state]}
      accessible={!decorative}
      accessibilityLabel={decorative ? undefined : RUSHY_META[state].alt}
      resizeMode="contain"
      style={[{ width: size, height: size }, style]}
    />
  );

  if (animate === 'none') return img;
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
    color: BrandColors.gray,
  },
});
