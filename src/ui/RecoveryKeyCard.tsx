import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Alert, Share, StyleSheet, Text, View } from 'react-native';
import { useFamily } from '@/data/store';
import { useI18n } from '@/i18n';
import { SmallButton } from '@/ui/components';
import { colors } from '@/ui/theme';

/**
 * Admins only. Makes the family's recovery key: a long code that lets someone become an admin again if every admin
 * has lost their phone. It is shown once, right after it is made, and never stored on the phone.
 */
export function RecoveryKeyCard() {
  const { t, lang } = useI18n();
  const { session, createRecoveryKey } = useFamily();
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const isSet = !!session.recoveryKeySetAt;

  const make = async () => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      setKey(await createRecoveryKey());
      setCopied(false);
    } catch (e) {
      console.warn('Could not make the recovery key', (e as { code?: string })?.code ?? e);
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const confirmMake = () => {
    if (!isSet) return void make();
    Alert.alert(t('recoveryReplaceH'), t('recoveryReplaceSure'), [
      { text: t('cancel'), style: 'cancel' },
      { text: t('recoveryMakeNew'), style: 'destructive', onPress: () => void make() },
    ]);
  };

  if (key) {
    return (
      <View style={[styles.card, styles.showing]}>
        <Text style={styles.label}>{t('recoveryShowH')}</Text>
        <Text selectable style={styles.key}>{key}</Text>
        <Text style={styles.note}>{t('recoveryShowSub')}</Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <SmallButton
            label={copied ? t('copied') : t('recoveryCopy')}
            style={{ flex: 1 }}
            onPress={() => {
              Clipboard.setStringAsync(key).then(() => setCopied(true)).catch(() => {});
            }}
          />
          <SmallButton label={t('sendShort')} style={{ flex: 1 }} onPress={() => Share.share({ message: `${t('appName')}: ${t('recoveryH')}\n${key}` }).catch(() => {})} />
        </View>
        <SmallButton label={t('recoverySaved')} tone="primary" style={{ minHeight: 56 }} onPress={() => setKey(null)} />
      </View>
    );
  }

  const when = session.recoveryKeySetAt ? new Date(session.recoveryKeySetAt).toLocaleDateString(lang === 'pl' ? 'pl-PL' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  return (
    <View style={styles.card}>
      <Text style={styles.label}>{t('recoveryH')}</Text>
      <Text style={styles.note}>{isSet ? t('recoverySet', { date: when }) : t('recoveryNone')}</Text>
      {error ? <Text style={[styles.note, { color: colors.danger }]}>{t('recoveryFailed')}</Text> : null}
      <SmallButton
        label={busy ? t('working') : isSet ? t('recoveryMakeNew') : t('recoveryMake')}
        tone={isSet ? 'outline' : 'primary'}
        style={{ minHeight: 56 }}
        onPress={confirmMake}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 10, borderRadius: 18, backgroundColor: colors.card, borderWidth: 2, borderColor: colors.inputBorder },
  showing: { backgroundColor: colors.primaryTint, borderColor: colors.primary },
  label: { fontWeight: '700', fontSize: 16, letterSpacing: 1.3, textTransform: 'uppercase', color: colors.teal },
  key: { fontWeight: '800', fontSize: 24, lineHeight: 34, letterSpacing: 1, color: colors.ink },
  note: { fontSize: 16, lineHeight: 20, color: colors.muted },
});
