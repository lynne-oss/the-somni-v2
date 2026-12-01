import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  SafeAreaView, StyleSheet, Alert, ActivityIndicator,
  KeyboardAvoidingView, Platform, AppState,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import {
  useAudioRecorder,
  useAudioRecorderState,
  setAudioModeAsync,
  requestRecordingPermissionsAsync,
  RecordingPresets,
} from 'expo-audio';
import {
  setNotificationHandler,
  requestPermissionsAsync as requestNotificationPermissionsAsync,
  getLastNotificationResponseAsync,
  addNotificationReceivedListener,
  addNotificationResponseReceivedListener,
  cancelAllScheduledNotificationsAsync,
  scheduleNotificationAsync,
  SchedulableTriggerInputTypes,
} from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File as EXFile, Paths } from 'expo-file-system';
import Purchases from 'react-native-purchases';
import Btn from './Btn';
import PaywallScreen from './PaywallScreen';
import { C } from './theme';
import { LogEntry, LOG_KEY, DIAG_LOG_KEY } from './types';
import { startBedtime, startMorning, stop } from 'somni-audio';

const _origLog = console.log.bind(console);
console.log = (...args: any[]) => {
  _origLog(...args);
  const msg = args.map(a => (typeof a === 'string' ? a : String(a))).join(' ');
  if (msg.startsWith('[Somni]')) {
    const line = `${new Date().toISOString().slice(0, 10)} ${msg}`;
    AsyncStorage.getItem(DIAG_LOG_KEY)
      .then(raw => {
        const arr: string[] = raw ? JSON.parse(raw) : [];
        arr.push(line);
        return AsyncStorage.setItem(DIAG_LOG_KEY, JSON.stringify(arr.length > 500 ? arr.slice(-500) : arr));
      })
      .catch(() => {});
  }
};

const REC_URI_KEY  = '@somni_rec';
const BEDTIME_KEY  = '@somni_bed';
const WAKETIME_KEY  = '@somni_wake';
const STATEMENT_KEY = '@somni_statement';
const FREQUENCY_KEY = '@somni_frequency';
const MODE_KEY      = '@somni_mode';
const ENTITLEMENT_ID = 'The Somni Pro';

const NETLIFY_URL = 'https://thesomni.app/.netlify/functions/generate-intention';

type SignalPhase = 'input' | 'loading' | 'result' | 'direct';
type Frequency = 'delta' | 'alpha' | 'theta';
type Mode = 'you' | 'i' | 'question';

const MODE_OPTIONS: { value: Mode; name: string; desc: string }[] = [
  { value: 'i',        name: 'I',        desc: 'Declare it. Said as yourself, as the person you are becoming. Spoken like it is already decided.' },
  { value: 'you',      name: 'You',      desc: 'Your future self. The version of you who is already there, speaking to you.' },
  { value: 'question', name: 'Question', desc: 'Ask it. Ask what you want to be true. Let your mind go looking for the answer.' },
];

function getFrequencyAsset(freq: string) {
  if (freq === 'alpha') return require('./assets/audio/alpha.mp3');
  if (freq === 'theta') return require('./assets/audio/theta.mp3');
  return require('./assets/audio/delta.mp3');
}

function getFrequencyLabel(freq: string) {
  if (freq === 'alpha') return 'Alpha';
  if (freq === 'theta') return 'Theta';
  return 'Delta';
}

setNotificationHandler({
  handleNotification: async (notification) => {
    const isWake = notification.request.content.data?.type === 'waketime';
    return {
      shouldShowBanner: isWake,
      shouldShowList:   isWake,
      shouldPlaySound:  isWake,
      shouldSetBadge:   false,
    };
  },
});

interface Props {
  onShowLog: () => void;
}

export default function RecordScreen({ onShowLog }: Props) {
  const [isRecording,   setIsRecording]   = useState(false);
  const [isPlaying,     setIsPlaying]     = useState(false);
  const [isWakePlaying, setIsWakePlaying] = useState(false);
  const [hasRecording,  setHasRecording]  = useState(false);
  const [bedtime,       setBedtime]       = useState('22:00');
  const [waketime,      setWaketime]      = useState('07:00');
  const [status,        setStatus]        = useState('Record your sleep audio to begin.');
  const [frequency,     setFrequency]     = useState<Frequency>('delta');
  const [mode,          setMode]          = useState<Mode>('you');

  const [signalPhase,   setSignalPhase]   = useState<SignalPhase>('input');
  const [ans1,          setAns1]          = useState('');
  const [ans2,          setAns2]          = useState('');
  const [statement,     setStatement]     = useState('');
  const [wakeStatement, setWakeStatement] = useState('');

  const [isSubscribed,  setIsSubscribed]  = useState(false);
  const [showPaywall,   setShowPaywall]   = useState(false);

  const recorder      = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder);

  const lastPlayedRef    = useRef('');
  const isWakePlayingRef = useRef(false);
  const loopTypeRef      = useRef<'bedtime' | 'waketime' | null>(null);

  async function selectFrequency(freq: Frequency) {
    setFrequency(freq);
    await AsyncStorage.setItem(FREQUENCY_KEY, freq).catch(() => {});
  }

  async function selectMode(m: Mode) {
    setMode(m);
    await AsyncStorage.setItem(MODE_KEY, m).catch(() => {});
  }

  async function stopPlayback() {
    await stop();
    setIsPlaying(false);
    setIsWakePlaying(false);
    loopTypeRef.current = null;
    setStatus('Stopped.');
  }

  async function checkSubscriptionStatus() {
    try {
      const customerInfo = await Purchases.getCustomerInfo();
      const active = !!customerInfo.entitlements.active[ENTITLEMENT_ID];
      setIsSubscribed(active);
      return active;
    } catch (e) {
      console.log('[Somni] subscription check failed', String(e));
      return isSubscribed;
    }
  }

  async function handleRecordPress() {
    if (isRecording) {
      toggleRecording();
      return;
    }
    const active = await checkSubscriptionStatus();
    if (!active) {
      setShowPaywall(true);
      return;
    }
    toggleRecording();
  }

  async function handleSubscribe(plan: 'monthly' | 'annual') {
    try {
      const offerings = await Purchases.getOfferings();
      const pkg = offerings.current?.availablePackages.find(p =>
        plan === 'annual' ? p.packageType === 'ANNUAL' : p.packageType === 'MONTHLY'
      );
      if (!pkg) {
        Alert.alert('Not available yet', 'Subscriptions are being set up. Please try again shortly.');
        return;
      }
      const { customerInfo } = await Purchases.purchasePackage(pkg);
      const active = !!customerInfo.entitlements.active[ENTITLEMENT_ID];
      setIsSubscribed(active);
      if (active) setShowPaywall(false);
    } catch (e: any) {
      if (!e?.userCancelled) {
        Alert.alert('Purchase failed', e?.message ?? 'Something went wrong. Please try again.');
      }
    }
  }

  async function handleRestore() {
    try {
      const customerInfo = await Purchases.restorePurchases();
      const active = !!customerInfo.entitlements.active[ENTITLEMENT_ID];
      setIsSubscribed(active);
      if (active) {
        setShowPaywall(false);
        Alert.alert('Restored', 'Your subscription has been restored.');
      } else {
        Alert.alert('Nothing to restore', 'No active subscription was found for this Apple ID.');
      }
    } catch (e: any) {
      Alert.alert('Restore failed', e?.message ?? 'Something went wrong. Please try again.');
    }
  }

  useEffect(() => {
    console.log('[Somni] RecordScreen useEffect mounted');
    let timer: ReturnType<typeof setInterval>;
    const mounted = { current: true };
    const lastResponsePromise = getLastNotificationResponseAsync();

    checkSubscriptionStatus();

    const onResponse = addNotificationResponseReceivedListener(async (resp) => {
      console.log('[Somni] notif-response received, type:', resp.notification.request.content.data?.type);
      try {
        const t = resp.notification.request.content.data?.type as 'bedtime' | 'waketime' | undefined;
        const uri = await AsyncStorage.getItem(REC_URI_KEY);
        if (!uri) return;
        if (t === 'bedtime' && loopTypeRef.current === null) {
          const savedFreq = (await AsyncStorage.getItem(FREQUENCY_KEY)) || 'delta';
          const { Asset } = await import('expo-asset');
          const [asset] = await Asset.loadAsync(getFrequencyAsset(savedFreq));
          startBedtime(uri, asset.localUri!);
          loopTypeRef.current = 'bedtime';
          setIsPlaying(true);
          setStatus('Playing — fades out from 8 min, silent at 12 min.');
          setTimeout(() => { loopTypeRef.current = null; }, 12 * 60 * 1000);
        }
        if (t === 'waketime' && loopTypeRef.current === null) {
          startMorning(uri);
          loopTypeRef.current = 'waketime';
          setIsPlaying(true);
          setIsWakePlaying(true);
          isWakePlayingRef.current = true;
          setStatus('Good morning.');
        }
      } catch (e) { console.log('[Somni] notif-error', String(e)); }
    });

    (async () => {
      try {
        await requestRecordingPermissionsAsync();
        const { granted } = await requestNotificationPermissionsAsync();
        if (!mounted.current) return;
        if (!granted) Alert.alert('Notifications disabled', 'Enable notifications for The Somni in iOS Settings.');
        const initMode = { allowsRecording: false, playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' as const };
        await setAudioModeAsync(initMode);
        const [savedUri, savedBed, savedWake, savedStatement, savedFreq, savedMode] = await Promise.all([
          AsyncStorage.getItem(REC_URI_KEY), AsyncStorage.getItem(BEDTIME_KEY), AsyncStorage.getItem(WAKETIME_KEY), AsyncStorage.getItem(STATEMENT_KEY), AsyncStorage.getItem(FREQUENCY_KEY), AsyncStorage.getItem(MODE_KEY),
        ]);
        if (!mounted.current) return;
        if (savedUri) { setHasRecording(true); setStatus('Recording loaded. Ready to schedule.'); }
        if (savedBed)       setBedtime(savedBed);
        if (savedWake)      setWaketime(savedWake);
        if (savedStatement) setWakeStatement(savedStatement);
        if (savedFreq === 'alpha' || savedFreq === 'theta' || savedFreq === 'delta') setFrequency(savedFreq);
        if (savedMode === 'you' || savedMode === 'i' || savedMode === 'question') setMode(savedMode);
        console.log('[Somni] checking lastResponsePromise');
        const lastResponse = await lastResponsePromise;
        console.log('[Somni] lastResponse type:', lastResponse?.notification.request.content.data?.type);
        if (!mounted.current) return;
        const launchType = lastResponse?.notification.request.content.data?.type as 'bedtime' | 'waketime' | undefined;
        if (launchType === 'bedtime' && savedUri && loopTypeRef.current === null) {
          const launchFreq = (await AsyncStorage.getItem(FREQUENCY_KEY)) || 'delta';
          const { Asset } = await import('expo-asset');
          const [asset] = await Asset.loadAsync(getFrequencyAsset(launchFreq));
          startBedtime(savedUri, asset.localUri!);
          loopTypeRef.current = 'bedtime';
          setIsPlaying(true);
          setTimeout(() => { loopTypeRef.current = null; }, 12 * 60 * 1000);
          setStatus('Playing — fades out from 8 min, silent at 12 min.');
        }
        if (launchType === 'waketime' && loopTypeRef.current === null) {
          if (savedStatement) setWakeStatement(savedStatement);
          setIsWakePlaying(true);
          isWakePlayingRef.current = true;
          if (savedUri) startMorning(savedUri);
        }


        timer = setInterval(async () => {
          if (!mounted.current) return;
          try {
            const now  = new Date();
            const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
            if (lastPlayedRef.current === hhmm) return;
            const [uri, bed, wake] = await Promise.all([
              AsyncStorage.getItem(REC_URI_KEY), AsyncStorage.getItem(BEDTIME_KEY), AsyncStorage.getItem(WAKETIME_KEY),
            ]);
            if (!mounted.current) return;
            if (lastPlayedRef.current === hhmm) return;
            if (uri && hhmm === bed && loopTypeRef.current === null) {
              lastPlayedRef.current = hhmm;
              const intervalFreq = (await AsyncStorage.getItem(FREQUENCY_KEY)) || 'delta';
              const { Asset } = await import('expo-asset');
              const [asset] = await Asset.loadAsync(getFrequencyAsset(intervalFreq));
              startBedtime(uri, asset.localUri!);
              loopTypeRef.current = 'bedtime';
              setIsPlaying(true);
              setStatus('Playing — fades out from 8 min, silent at 12 min.');
              setTimeout(() => { loopTypeRef.current = null; }, 12 * 60 * 1000);
            }
            if (uri && hhmm === wake && loopTypeRef.current === null) {
              lastPlayedRef.current = hhmm;
              startMorning(uri);
              loopTypeRef.current = 'waketime';
              setIsPlaying(true);
              setIsWakePlaying(true);
              isWakePlayingRef.current = true;
              setStatus('Good morning.');
            }
          } catch (e) { console.log('[Somni] notif-error', String(e)); }
        }, 60_000);
      } catch (e) { console.log('[Somni] notif-error', String(e)); }
    })();

    const onReceive = addNotificationReceivedListener(async (notif) => {
      try {
        const t = notif.request.content.data?.type as 'bedtime' | 'waketime' | undefined;
        const uri = await AsyncStorage.getItem(REC_URI_KEY);
        if (!uri) return;
        if (t === 'bedtime' && loopTypeRef.current === null) {
          const receiveFreq = (await AsyncStorage.getItem(FREQUENCY_KEY)) || 'delta';
          const { Asset } = await import('expo-asset');
          const [asset] = await Asset.loadAsync(getFrequencyAsset(receiveFreq));
          startBedtime(uri, asset.localUri!);
          loopTypeRef.current = 'bedtime';
          setIsPlaying(true);
          setTimeout(() => { loopTypeRef.current = null; }, 12 * 60 * 1000);
          setStatus('Playing — fades out from 8 min, silent at 12 min.');
        }
        if (t === 'waketime' && loopTypeRef.current === null) {
          startMorning(uri);
          loopTypeRef.current = 'waketime';
          setIsPlaying(true);
          setIsWakePlaying(true);
          isWakePlayingRef.current = true;
          setStatus('Good morning.');
        }
      } catch (e) { console.log('[Somni] notif-error', String(e)); }
    });

    const appStateSub = AppState.addEventListener('change', (state) => {
      console.log('[Somni] AppState ->', state, '| loopType:', loopTypeRef.current, '| waking:', isWakePlayingRef.current);
    });
    return () => {
      console.log('[Somni] RecordScreen useEffect cleanup');
      mounted.current = false; clearInterval(timer); onReceive.remove(); onResponse.remove(); appStateSub.remove();
    };
  }, []);

  async function toggleRecording() {
    if (isRecording) {
      setIsRecording(false);
      try {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) {
          Alert.alert('Recording failed', 'No audio file was produced. Please try again.');
          setStatus('Recording failed — no file produced.');
          return;
        }
        const destFile = new EXFile(Paths.document, 'somni_recording.m4a');
        if (destFile.exists) destFile.delete();
        new EXFile(uri).copy(destFile);
        await AsyncStorage.setItem(REC_URI_KEY, destFile.uri);
        await AsyncStorage.setItem(STATEMENT_KEY, statement).catch(() => {});
        setWakeStatement(statement);
        setHasRecording(true);
        setStatus('Saved. Set your times above, then tap Schedule.');
        const entry: LogEntry = { id: Date.now().toString(), timestamp: Date.now(), text: statement, ans1, ans2 };
        const raw = await AsyncStorage.getItem(LOG_KEY).catch(() => null);
        const existing: LogEntry[] = raw ? JSON.parse(raw) : [];
        await AsyncStorage.setItem(LOG_KEY, JSON.stringify([entry, ...existing])).catch(() => {});
      } catch (e: any) {
        const msg = e?.message ?? String(e) ?? 'Unknown error';
        Alert.alert('Save failed', msg);
        setStatus(`Save error: ${msg}`);
      } finally {
        const afterRecMode = { allowsRecording: false, playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' as const };
        setAudioModeAsync(afterRecMode).catch(() => {});
      }
    } else {
      try {
        setStatus('Checking microphone permission...');
        const { granted } = await requestRecordingPermissionsAsync();
        if (!granted) {
          Alert.alert('Microphone access required', 'Go to iOS Settings → Privacy & Security → Microphone and enable The Somni.');
          setStatus('Microphone permission not granted.');
          return;
        }
        setStatus('Configuring audio session...');
        const recMode = { allowsRecording: true, playsInSilentMode: true };
        await setAudioModeAsync(recMode);
        setStatus('Preparing recorder...');
        await recorder.prepareToRecordAsync();
        setStatus('Starting...');
        recorder.record();
        setIsRecording(true);
        setStatus('Recording...');
      } catch (e: any) {
        const msg = (e?.message ?? String(e)) || 'Unknown error';
        Alert.alert('Recording failed', msg);
        setStatus(`Recording error: ${msg}`);
      }
    }
  }

  async function schedule() {
    console.log('[Somni] schedule() entered');
    if (!hasRecording) { Alert.alert('No recording', 'Record audio first, then schedule.'); return; }
    console.log('[Somni] step 1: hasRecording ok, parsing times');
    const [bh, bm] = bedtime.split(':').map(Number);
    const [wh, wm] = waketime.split(':').map(Number);
    console.log('[Somni] step 2: parsed bh=%s bm=%s wh=%s wm=%s', bh, bm, wh, wm);
    if ([bh, bm, wh, wm].some(isNaN) || bh > 23 || bm > 59 || wh > 23 || wm > 59) {
      Alert.alert('Invalid time', 'Use 24-hour HH:MM format, e.g. 22:30 or 07:00.'); return;
    }
    try {
      console.log('[Somni] step 3: calling AsyncStorage.multiSet');
      await AsyncStorage.multiSet([[BEDTIME_KEY, bedtime], [WAKETIME_KEY, waketime]]);
      console.log('[Somni] step 4: calling cancelAllScheduledNotificationsAsync');
      await cancelAllScheduledNotificationsAsync();
      console.log('[Somni] step 5: calling scheduleNotificationAsync (bedtime), SchedulableTriggerInputTypes=', SchedulableTriggerInputTypes);
      await scheduleNotificationAsync({
        content: { title: 'Somni — Sleep', body: 'Time to sleep. Tap to start. Audio will not begin without it.', data: { type: 'bedtime' } },
        trigger: { type: SchedulableTriggerInputTypes.DAILY, hour: bh, minute: bm },
      });
      console.log('[Somni] step 6: calling scheduleNotificationAsync (wake)');
      await scheduleNotificationAsync({
        content: { title: 'Somni — Reminder', body: 'Tap to see your intention.', sound: 'default', data: { type: 'waketime' } },
        trigger: { type: SchedulableTriggerInputTypes.DAILY, hour: wh, minute: wm },
      });
      console.log('[Somni] step 7: all scheduled, updating status');
      setStatus(`Start ${bedtime} · Wake ${waketime}`);
      Alert.alert('Scheduled', `Start ${bedtime}: intention + ${getFrequencyLabel(frequency)} play for 12 min, fading from 8 min.\nReminder ${waketime}: tap the notification to see your intention.`);
    } catch (e: any) {
      const msg = e?.message ?? String(e) ?? 'Unknown error';
      console.log('[Somni] schedule() caught error at last step reached above:', msg);
      Alert.alert('Schedule failed', msg);
      setStatus(`Schedule error: ${msg}`);
    }
  }

  async function callNetlify(a1: string, a2: string) {
    setSignalPhase('loading');
    try {
      const res = await fetch(NETLIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ans1: a1, ans2: a2, mode }),
      });
      if (!res.ok) throw new Error(`Server error ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const intention = (data.intention as string).trim();
      setStatement(intention);
      setSignalPhase('result');
    } catch (e: any) {
      Alert.alert('Error', e.message ?? 'Something went wrong. Check your connection and try again.');
      setSignalPhase('input');
    }
  }

  function handleGenerate() {
    const a1 = ans1.trim();
    const a2 = ans2.trim();
    if (!a1 || !a2) { Alert.alert('', 'Please fill in both fields before generating.'); return; }
    callNetlify(a1, a2);
  }

  function handleSimplify() { callNetlify(ans1.trim(), ans2.trim()); }
  function handleTryAgain() { setSignalPhase('input'); setStatement(''); setAns1(''); setAns2(''); }

  const recordLabel = isRecording ? 'Stop Recording' : signalPhase === 'result' ? 'Record in your voice' : 'Start Recording';

  if (showPaywall) {
    return (
      <PaywallScreen
        intentionPreview={statement}
        onSubscribe={handleSubscribe}
        onRestore={handleRestore}
        onClose={() => setShowPaywall(false)}
      />
    );
  }

  if (isWakePlaying) {
    return (
      <SafeAreaView style={s.wakeRoot}>
        <StatusBar style="dark" />
        <View style={s.wakeInner}>
          <Text style={s.wakeTitle}>The Somni</Text>
          <View style={s.wakeRule} />
          {!!wakeStatement && <Text style={s.wakeStatement}>{wakeStatement}</Text>}
          <View style={{ marginTop: 48 }}>
            <Btn label="Stop" onPress={stopPlayback} dark />
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.root}>
      <StatusBar style="light" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={s.inner} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          <View style={s.headerRow}>
            <Text style={s.title}>The Somni</Text>
            <TouchableOpacity onPress={onShowLog} activeOpacity={0.6} style={s.logLinkWrap}>
              <Text style={s.logLink}>Log</Text>
            </TouchableOpacity>
          </View>
          <View style={s.rule} />
          <Text style={s.sectionHeading}>Before You Record</Text>
          {signalPhase === 'loading' && (
            <View style={s.loadingWrap}>
              <ActivityIndicator color={C.primary} size="small" />
              <Text style={s.loadingText}>Finding your signal...</Text>
            </View>
          )}
          {signalPhase === 'input' && (
            <>
              <Text style={s.label}>What are you committed to right now</Text>
              <TextInput value={ans1} onChangeText={setAns1} multiline style={s.signalInput} placeholderTextColor={C.secondary} placeholder="..." />
              <Text style={[s.label, { marginTop: 24 }]}>What usually pulls you off it</Text>
              <TextInput value={ans2} onChangeText={setAns2} multiline style={s.signalInput} placeholderTextColor={C.secondary} placeholder="..." />
              <Text style={[s.label, { marginTop: 24 }]}>Choose how you speak to yourself</Text>
              {MODE_OPTIONS.map(opt => (
                <TouchableOpacity
                  key={opt.value}
                  onPress={() => selectMode(opt.value)}
                  activeOpacity={0.7}
                  style={[s.freqRow, mode === opt.value && s.freqRowSelected]}
                >
                  <Text style={[s.freqName, mode === opt.value && s.freqNameSelected]}>{opt.name}</Text>
                  <Text style={[s.freqDesc, mode === opt.value && s.freqDescSelected]}>{opt.desc}</Text>
                </TouchableOpacity>
              ))}
              <View style={{ marginTop: 28 }}>
                <Btn label="Generate" onPress={handleGenerate} />
              </View>
              <TouchableOpacity onPress={() => setSignalPhase('direct')} style={s.skipWrap} activeOpacity={0.6}>
                <Text style={s.skip}>Already know what to say? Record directly.</Text>
              </TouchableOpacity>
            </>
          )}
          {signalPhase === 'result' && (
            <>
              <Text style={s.resultLabel}>Your signal</Text>
              <Text style={s.resultStatement}>{'"'}{statement}{'"'}</Text>
              <View style={{ marginTop: 20 }}>
                <Btn label="Regenerate" onPress={handleSimplify} />
              </View>
              <View style={{ marginTop: 12 }}>
                <Btn label="Start over" onPress={handleTryAgain} />
              </View>
            </>
          )}
          {signalPhase === 'direct' && (
            <TouchableOpacity onPress={() => setSignalPhase('input')} style={s.skipWrap} activeOpacity={0.6}>
              <Text style={s.skip}>Answer the questions to generate a statement instead.</Text>
            </TouchableOpacity>
          )}
          <View style={s.sectionRule} />
          <Btn label={recordLabel} onPress={handleRecordPress} />

          {hasRecording && (
            <>
              <Text style={[s.sectionHeading, { marginTop: 32 }]}>Choose your frequency</Text>
              <TouchableOpacity
                onPress={() => selectFrequency('delta')}
                activeOpacity={0.7}
                style={[s.freqRow, frequency === 'delta' && s.freqRowSelected]}
              >
                <View style={s.freqRowTop}>
                  <Text style={[s.freqName, frequency === 'delta' && s.freqNameSelected]}>Delta</Text>
                  <Text style={[s.freqHz, frequency === 'delta' && s.freqHzSelected]}>0.5–4 Hz</Text>
                </View>
                <Text style={[s.freqDesc, frequency === 'delta' && s.freqDescSelected]}>Your brain's deepest repair state. Use it while you sleep to physically heal and reset the subconscious overnight.</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => selectFrequency('alpha')}
                activeOpacity={0.7}
                style={[s.freqRow, frequency === 'alpha' && s.freqRowSelected]}
              >
                <View style={s.freqRowTop}>
                  <Text style={[s.freqName, frequency === 'alpha' && s.freqNameSelected]}>Alpha</Text>
                  <Text style={[s.freqHz, frequency === 'alpha' && s.freqHzSelected]}>8–12 Hz</Text>
                </View>
                <Text style={[s.freqDesc, frequency === 'alpha' && s.freqDescSelected]}>The gateway state — calm, alert, highly receptive. Use it while visualizing your goals or repeating your affirmation.</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => selectFrequency('theta')}
                activeOpacity={0.7}
                style={[s.freqRow, frequency === 'theta' && s.freqRowSelected]}
              >
                <View style={s.freqRowTop}>
                  <Text style={[s.freqName, frequency === 'theta' && s.freqNameSelected]}>Theta</Text>
                  <Text style={[s.freqHz, frequency === 'theta' && s.freqHzSelected]}>4–7 Hz</Text>
                </View>
                <Text style={[s.freqDesc, frequency === 'theta' && s.freqDescSelected]}>The subconscious doorway. Use it to release old emotional patterns and rewire deep-seated beliefs.</Text>
              </TouchableOpacity>
            </>
          )}

          <Text style={[s.label, { marginTop: 32 }]}>Start time</Text>
          <TextInput value={bedtime} onChangeText={setBedtime} keyboardType="numbers-and-punctuation" placeholderTextColor={C.secondary} style={s.input} />
          <Text style={[s.label, { marginTop: 20 }]}>Reminder time</Text>
          <Text style={s.fieldHint}>You'll get a notification with your intention at this time.</Text>
          <TextInput value={waketime} onChangeText={setWaketime} keyboardType="numbers-and-punctuation" placeholderTextColor={C.secondary} style={s.input} />
          <View style={{ marginTop: 32 }}>
            <Btn label="Schedule Daily Playback" onPress={schedule} />
            <Text style={s.safetyNote}>Not for use while driving or operating machinery.</Text>
          </View>
          <View style={{ marginTop: 12 }}>
            <Btn label="Stop Playback" onPress={stopPlayback} />
          </View>
          <Text style={s.status}>
            {isRecording && (recorderState.durationMillis ?? 0) > 0
              ? `Recording... ${Math.floor((recorderState.durationMillis ?? 0) / 1000)}s`
              : status}
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0B0D' },
  inner: { paddingHorizontal: 28, paddingTop: 48, paddingBottom: 60 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 20 },
  title: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 42, color: C.primary, letterSpacing: 2 },
  logLinkWrap: { paddingBottom: 6 },
  logLink: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, letterSpacing: 2, textTransform: 'uppercase', textDecorationLine: 'underline' },
  rule: { height: 1, backgroundColor: C.border, marginBottom: 36 },
  sectionRule: { height: 1, backgroundColor: C.border, marginTop: 36, marginBottom: 32 },
  sectionHeading: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, letterSpacing: 2, textTransform: 'uppercase', marginBottom: 28 },
  label: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, letterSpacing: 1, textTransform: 'uppercase', marginBottom: 8, marginTop: 4 },
  safetyNote: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, textAlign: 'center', marginTop: 12 },
  fieldHint: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 12, color: C.secondary, marginBottom: 8, lineHeight: 17 },
  input: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 18, color: C.primary, borderWidth: 1, borderColor: C.border, borderRadius: 2, paddingVertical: 12, paddingHorizontal: 14, backgroundColor: C.inputBg },
  signalInput: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 18, color: C.primary, borderWidth: 1, borderColor: C.border, borderRadius: 2, paddingVertical: 14, paddingHorizontal: 14, backgroundColor: C.inputBg, minHeight: 80, textAlignVertical: 'top' },
  skipWrap: { marginTop: 28, alignItems: 'center' },
  skip: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 13, color: C.secondary, textDecorationLine: 'underline' },
  loadingWrap: { marginTop: 40, alignItems: 'center', gap: 16 },
  loadingText: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 14, color: C.secondary, letterSpacing: 1 },
  resultLabel: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, letterSpacing: 2, textTransform: 'uppercase', marginBottom: 16 },
  resultStatement: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 26, color: C.primary, lineHeight: 38, letterSpacing: 0.5 },
  status: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 13, color: C.secondary, lineHeight: 22, marginTop: 36 },
  wakeRoot: { flex: 1, backgroundColor: '#F5F1EB' },
  wakeInner: { flex: 1, paddingHorizontal: 28, justifyContent: 'center', alignItems: 'center' },
  wakeTitle: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 42, color: '#0B0B0D', letterSpacing: 2, marginBottom: 20 },
  wakeRule: { width: '100%', height: 1, backgroundColor: '#D8D2C8', marginBottom: 40 },
  wakeStatement: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 26, color: '#0B0B0D', lineHeight: 38, letterSpacing: 0.5, textAlign: 'center', paddingHorizontal: 8 },
  freqRow: { borderWidth: 1, borderColor: C.border, backgroundColor: C.inputBg, borderRadius: 2, paddingVertical: 14, paddingHorizontal: 16, marginBottom: 10 },
  freqRowSelected: { backgroundColor: C.btnBg, borderColor: C.btnBg },
  freqRowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  freqName: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 18, color: C.primary, letterSpacing: 0.5 },
  freqNameSelected: { color: C.btnText },
  freqHz: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 10, color: C.secondary, letterSpacing: 1 },
  freqHzSelected: { color: C.btnText },
  freqDesc: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 12, color: C.secondary, marginTop: 4 },
  freqDescSelected: { color: C.btnText },
});