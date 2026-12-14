import { Redirect, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { buy, loadOffers, purchasesAvailable, restore, startPurchases, type Offer } from '@/data/purchases';
import { useFamily } from '@/data/store';
import { useI18n } from '@/i18n';
import { BigButton, Body, H1, Screen, SmallButton, TopBar } from '@/ui/components';
import { colors } from '@/ui/theme';

/** Where a family buys the Family Pass or more seats. Shown when a free limit is reached, and reachable from Family. */
export default function Upgrade() {
  const router = useRouter();
  const { t } = useI18n();
  const { session } = useFamily();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<'' | 'bought' | 'failed' | 'restored'>('');

  useEffect(() => {
    if (!session.familyId) return;
    startPurchases(session.familyId)
      .then(loadOffers)
      .then(setOffers)
      .catch((e) => console.warn('Could not load purchases', e?.code ?? e));
  }, [session.familyId]);

  if (!session.signedIn) return <Redirect href="/welcome" />;
  if (session.pending) return <Redirect href="/waiting" />;

  const run = async (fn: () => Promise<unknown>, ok: 'bought' | 'restored') => {
    if (busy) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await fn();
      if (r !== 'cancelled') setMsg(ok);
    } catch (e) {
      console.warn('Purchase failed', (e as { code?: string })?.code ?? e);
      setMsg('failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <TopBar onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ gap: 14, paddingBottom: 28 }}>
        <H1>{t('upgradeH')}</H1>
        <Body>{t('upgradeSub')}</Body>
        {!session.isAdmin ? <Body>{t('upgradeOnlyAdmin')}</Body> : null}
        {!purchasesAvailable() || offers.length === 0 ? <Body>{t('upgradeNone')}</Body> : null}
        {session.isAdmin
          ? offers.map((o) => (
              <BigButton
                key={o.id}
                label={busy ? t('upgradeWorking') : `${o.title} · ${o.price}`}
                height={88}
                disabled={busy}
                onPress={() => run(() => buy(o), 'bought')}
              />
            ))
          : null}
        {msg === 'bought' ? <Text style={styles.ok}>{t('upgradeBought')}</Text> : null}
        {msg === 'restored' ? <Text style={styles.ok}>{t('upgradeRestored')}</Text> : null}
        {msg === 'failed' ? <Text style={styles.bad}>{t('upgradeFailed')}</Text> : null}
        {purchasesAvailable() ? (
          <SmallButton label={t('upgradeRestore')} onPress={() => run(restore, 'restored')} />
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  ok: { fontSize: 18, fontWeight: '700', color: colors.teal },
  bad: { fontSize: 18, fontWeight: '700', color: colors.danger },
});
