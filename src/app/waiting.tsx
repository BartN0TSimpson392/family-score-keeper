import { Redirect, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { useFamily } from '@/data/store';
import { useI18n } from '@/i18n';
import { BigButton, Body, ErrorText, Field, H1, Screen, SmallButton } from '@/ui/components';
import { PhotoPicker } from '@/ui/PhotoPicker';
import { colors } from '@/ui/theme';
import { Icon, type IconName } from '@/ui/Icon';

/** Shown to someone who joined with the code and is waiting for an admin to say yes. */
export default function Waiting() {
  const router = useRouter();
  const { t } = useI18n();
  const { session, setMyPhoto, signOut, refreshRequest, recoverAdmin } = useFamily();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState<'' | 'waiting' | 'missing' | 'error'>('');
  const [showKey, setShowKey] = useState(false);
  const [keyText, setKeyText] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<'' | 'wrong' | 'locked' | 'missing' | 'failed'>('');
  if (!session.signedIn) return <Redirect href="/welcome" />;
  if (!session.pending) return <Redirect href="/home" />;

  const startOver = () => {
    Alert.alert(t('startOver'), t('startOverSure'), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('startOver'),
        style: 'destructive',
        onPress: () => {
          signOut();
          router.dismissAll();
          router.replace('/welcome');
        },
      },
    ]);
  };

  const check = async () => {
    if (checking) return;
    setChecking(true);
    setStatus('');
    try {
      const r = await refreshRequest();
      if (r === 'waiting') setStatus('waiting');
      else if (r === 'missing') setStatus('missing');
    } catch {
      setStatus('error');
    } finally {
      setChecking(false);
    }
  };

  const submitKey = async () => {
    if (keyBusy || keyText.trim().length === 0) return;
    setKeyBusy(true);
    setKeyError('');
    try {
      await recoverAdmin(keyText);
      await refreshRequest(); // the request is now approved, so this moves on to the family
    } catch (e) {
      const code = (e as { code?: string })?.code;
      console.warn('Recovery key failed', code ?? e);
      setKeyError(code === 'functions/permission-denied' || code === 'functions/invalid-argument' ? 'wrong' : code === 'functions/resource-exhausted' ? 'locked' : code === 'functions/failed-precondition' ? 'missing' : 'failed');
    } finally {
      setKeyBusy(false);
    }
  };

  const badge = (bg: string, symbol: IconName) => (
    <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={symbol} size={48} color={colors.cream} />
    </View>
  );

  if (session.declined) {
    return (
      <Screen bottom={<BigButton label={t('startOver')} onPress={startOver} />}>
        <ScrollView contentContainerStyle={{ gap: 16, paddingTop: 40 }}>
          {badge(colors.danger, 'hand-back-right-outline')}
          <H1>{t('declinedH')}</H1>
          <Body>{t('declinedBody')}</Body>
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen
      bottom={
        <View style={{ gap: 10 }}>
          <BigButton label={checking ? t('working') : t('waitingCheck')} disabled={checking} onPress={check} />
          <BigButton label={t('startOver')} tone="outline" height={60} onPress={startOver} />
        </View>
      }
    >
      <ScrollView contentContainerStyle={{ gap: 16, paddingTop: 40 }}>
        {badge(colors.teal, 'timer-sand')}
        <H1>{t('waitingH')}</H1>
        <Body>{t('waitingBody')}</Body>
        {status === 'waiting' ? <Body style={{ color: colors.ink, fontWeight: '700' }}>{t('stillWaiting')}</Body> : null}
        {status === 'missing' ? <ErrorText>{t('requestMissing')}</ErrorText> : null}
        {status === 'error' ? <ErrorText>{t('checkFailed')}</ErrorText> : null}
        {showKey ? (
          <View style={{ gap: 10 }}>
            <Field label={t('recoveryFieldLabel')} value={keyText} onChangeText={setKeyText} autoCapitalize="characters" autoCorrect={false} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" />
            {keyError === 'wrong' ? <ErrorText>{t('recoveryWrong')}</ErrorText> : null}
            {keyError === 'locked' ? <ErrorText>{t('badCodeLocked')}</ErrorText> : null}
            {keyError === 'missing' ? <ErrorText>{t('recoveryNoRequest')}</ErrorText> : null}
            {keyError === 'failed' ? <ErrorText>{t('errorGeneric')}</ErrorText> : null}
            <SmallButton label={keyBusy ? t('working') : t('recoveryUse')} tone="primary" style={{ minHeight: 56 }} onPress={() => void submitKey()} />
          </View>
        ) : (
          <SmallButton label={t('recoveryHave')} style={{ minHeight: 52 }} onPress={() => setShowKey(true)} />
        )}
        {!session.photoUri ? (
          <View style={{ gap: 10 }}>
            <ErrorText>{t('waitingNoPhoto')}</ErrorText>
            <PhotoPicker
              onChange={(uri) => {
                if (busy) return;
                setBusy(true);
                setFailed(false);
                setMyPhoto(uri)
                  .catch(() => setFailed(true))
                  .finally(() => setBusy(false));
              }}
            />
            {busy ? <Body>{t('working')}</Body> : null}
            {failed ? <ErrorText>{t('myPhotoFailed')}</ErrorText> : null}
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
