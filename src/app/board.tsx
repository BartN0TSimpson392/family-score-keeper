import { useKeepAwake } from 'expo-keep-awake';
import * as ScreenOrientation from 'expo-screen-orientation';
import { Redirect, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { dealerFor, personName, serverFor, standings, useGame } from '@/data/game';
import { useI18n } from '@/i18n';
import { RoundEntry } from '@/ui/RoundEntry';
import { SideAvatar } from '@/ui/SideAvatar';
import { targetLine } from '@/ui/targetLine';

const GAP = 12;
const HEADER_LANDSCAPE = 60;
const HEADER_PORTRAIT = 96;
const SIDE = 20;
const BOTTOM = 14;
const GOLD = '#F2C94C';
/** A card's border and padding, top and bottom together. */
const CARD_CHROME = 28;
/** Line height of the score as a multiple of its font size. */
const LINE = 1.2;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Full-screen scoreboard for the whole room. Turns with the phone, keeps the screen on, and tapping a score opens the round box. */
export default function Board() {
  const router = useRouter();
  const { t } = useI18n();
  const { game, addRound } = useGame();
  const [entering, setEntering] = useState(false);
  const [focusUid, setFocusUid] = useState<string | null>(null);
  // The room is measured from the window itself, so it is right the moment the phone turns sideways.
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  useKeepAwake();

  useEffect(() => {
    // Follows the phone, portrait or landscape.
    ScreenOrientation.unlockAsync().catch(() => {});
  }, []);

  if (!game) return <Redirect href="/home" />;

  const { scores, winnerUids, loserUids } = standings(game);
  const dealerUid = dealerFor(game, game.rounds.length);
  const dealerSide = game.players.find((p) => p.uid === dealerUid || p.members?.some((m) => m.uid === dealerUid))?.uid;
  const dealerLabel = game.teams ? personName(game, dealerUid) ?? t('dealerBadge') : t('dealerBadge');
  const lastRound = game.scorer === 'tap' ? undefined : game.rounds[game.rounds.length - 1];
  const serverUid = serverFor(game);
  const n = game.players.length;

  // Tapping a card adds to the next round: one point in tap games, otherwise the same round box as Add round opens, ready on that player.
  const tapCard = (uid: string) => {
    if (game.scorer === 'tap') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      addRound({ [uid]: 1 });
      return;
    }
    setFocusUid(uid);
    setEntering(true);
  };
  const portrait = win.height >= win.width;
  const headerH = portrait ? HEADER_PORTRAIT : HEADER_LANDSCAPE;
  const boxW = Math.max(0, win.width - insets.left - insets.right - SIDE * 2);
  const boxH = Math.max(0, win.height - insets.top - insets.bottom - headerH - BOTTOM);
  // Landscape: one row of up to 4, then two rows. Portrait: a single column of up to 4, then two columns.
  const cols = portrait ? (n <= 4 ? 1 : 2) : n <= 4 ? n : Math.ceil(n / 2);
  const rows = Math.ceil(n / cols);
  const cardW = Math.max(0, Math.floor((boxW - (cols - 1) * GAP) / cols) - 1);
  const cardH = Math.max(0, Math.floor((boxH - (rows - 1) * GAP) / rows) - 1);

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
      <View style={[styles.header, { height: headerH }]}>
        <View style={portrait ? { flex: 1 } : { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 16 }}>
          <Text style={styles.title} numberOfLines={1}>{game.gameName}</Text>
          <Text style={[styles.sub, !portrait && { flex: 1 }]} numberOfLines={portrait ? 2 : 1}>{targetLine(game, t)}</Text>
        </View>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={t('close')} style={styles.close} hitSlop={10}>
          <MaterialCommunityIcons name="close" size={22} color="#FFFFFF" />
          <Text style={styles.closeText}>{t('close')}</Text>
        </Pressable>
      </View>

      <View style={[styles.area, { height: boxH + BOTTOM }]}>
        {boxW > 0
          ? game.players.map((p) => {
              const isWin = winnerUids.includes(p.uid);
              const isLose = loserUids.includes(p.uid);
              // Whoever deals (or serves) gets the gold frame and a badge. Leading and winning are shown by the crown and trophy only.
              const badge = p.uid === dealerSide ? { icon: 'cards-outline' as const, text: dealerLabel } : p.uid === serverUid ? { icon: 'table-tennis' as const, text: t('serving') } : null;
              const change = lastRound ? lastRound.points[p.uid] ?? 0 : null;
              const marker = isWin
                ? { icon: 'trophy-outline' as const, color: GOLD }
                : isLose
                  ? { icon: 'skull-outline' as const, color: '#F09595' }
                  : null;
              const compact = cardH < 150;
              const avatarSize = compact ? clamp(cardH * 0.5, 36, 64) : clamp(Math.min(cardW * 0.28, cardH * 0.45), 44, 96);
              const nameSize = clamp(avatarSize * 0.42, 20, 40);
              const subSize = clamp(avatarSize * 0.17, 12, 18);
              const wantedSize = Math.max(36, Math.min(cardH * (compact ? 0.5 : 0.45), cardW * (compact ? 0.3 : portrait ? 0.3 : 0.4)));
              // The height left for the number once the card's frame and the face or name above it have taken theirs.
              const room = cardH - CARD_CHROME - (compact ? nameSize * 1.25 : avatarSize + 8);
              // A short, wide card (four players in portrait) puts the number beside the name, where it can stay big.
              const beside = !compact && cardW >= 300 && room / LINE < wantedSize * 0.8;
              const scoreSize = beside ? Math.min(cardH * 0.5, cardW * 0.22) : Math.max(24, Math.min(wantedSize, room / LINE));
              const avatar = (
                <View style={[styles.ring, { borderRadius: avatarSize }, badge ? styles.ringGold : null]}>
                  <SideAvatar name={p.name} tint={p.tint} photoUri={p.photoUri} members={p.members} size={avatarSize} />
                </View>
              );
              const who = (
                <View style={{ flex: 1 }}>
                  <View style={styles.nameRow}>
                    <Text style={[styles.name, { fontSize: nameSize }]} numberOfLines={1}>{p.name}</Text>
                    {marker ? <MaterialCommunityIcons name={marker.icon} size={nameSize * 0.95} color={marker.color} /> : null}
                  </View>
                  {change !== null ? <Text style={[styles.lastRound, { fontSize: subSize }]} numberOfLines={!portrait && !compact ? 2 : 1}>{t('lastRound', { n: change > 0 ? `+${change}` : change < 0 ? `−${Math.abs(change)}` : '0' })}</Text> : null}
                </View>
              );
              const score = (
                <Text
                  style={[styles.score, { fontSize: scoreSize }, compact && { textAlign: 'left' }]}
                  // Beside the name the number takes only its own width, so it must not be auto-shrunk.
                  adjustsFontSizeToFit={!beside}
                  minimumFontScale={0.3}
                  numberOfLines={1}
                  accessibilityLabel={`${p.name}: ${scores[p.uid]}`}
                >
                  {scores[p.uid]}
                </Text>
              );
              return (
                <Pressable
                  key={p.uid}
                  onPress={() => tapCard(p.uid)}
                  accessibilityRole="button"
                  accessibilityLabel={`${p.name}: ${scores[p.uid]}`}
                  style={[styles.card, { width: cardW, height: cardH }, badge ? styles.dealer : null]}
                >
                  {badge ? (
                    <View style={styles.badge}>
                      <MaterialCommunityIcons name={badge.icon} size={clamp(cardH * 0.09, 16, 22)} color="#3A2D00" />
                      <Text style={[styles.badgeText, { fontSize: clamp(cardH * 0.08, 14, 20) }]} numberOfLines={1}>{badge.text}</Text>
                    </View>
                  ) : null}
                  {compact ? (
                    <View style={styles.compactRow}>
                      {avatar}
                      <View style={{ flex: 1 }}>
                        {who}
                        {score}
                      </View>
                    </View>
                  ) : beside ? (
                    <View style={styles.compactRow}>
                      {avatar}
                      {who}
                      {score}
                    </View>
                  ) : (
                    <>
                      <View style={styles.top}>
                        {avatar}
                        {who}
                      </View>
                      {score}
                    </>
                  )}
                </Pressable>
              );
            })
          : null}
      </View>
      <RoundEntry visible={entering} onClose={() => setEntering(false)} focusUid={focusUid} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#0F1525' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: SIDE },
  title: { flexShrink: 1, fontWeight: '800', fontSize: 28, color: '#FFFFFF' },
  sub: { flex: 1, fontSize: 20, color: '#AEB8D0' },
  close: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 2, borderColor: '#AEB8D0', flexDirection: 'row', alignItems: 'center', gap: 6 },
  closeText: { fontWeight: '700', fontSize: 18, color: '#FFFFFF' },
  area: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignContent: 'flex-start', gap: GAP, paddingHorizontal: SIDE, paddingBottom: BOTTOM },
  card: { borderRadius: 24, backgroundColor: '#1B2440', borderWidth: 4, borderColor: '#1B2440', paddingHorizontal: 14, paddingVertical: 10, justifyContent: 'space-between' },
  dealer: { borderColor: GOLD, backgroundColor: '#2B2A18' },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  compactRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  ring: { borderWidth: 3, borderColor: 'transparent', padding: 1 },
  ringGold: { borderColor: GOLD },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flexShrink: 1, fontWeight: '600', color: '#FFFFFF' },
  lastRound: { color: '#AEB8D0' },
  score: { textAlign: 'right', fontWeight: '600', letterSpacing: -2, color: '#FFFFFF' },
  badge: { position: 'absolute', top: -14, right: 16, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 3, borderRadius: 14, backgroundColor: GOLD },
  badgeText: { fontWeight: '700', color: '#3A2D00' },
});
