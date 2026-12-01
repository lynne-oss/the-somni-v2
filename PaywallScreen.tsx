import React, { useState, useEffect } from 'react';
import {
  View, Text, TouchableOpacity, ScrollView,
  SafeAreaView, StyleSheet, Linking,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import Purchases from 'react-native-purchases';
import { C } from './theme';
import Btn from './Btn';

type Plan = 'monthly' | 'annual';

interface Props {
  intentionPreview: string;
  onSubscribe: (plan: Plan) => void;
  onRestore: () => void;
  onClose: () => void;
}

const PRIVACY_URL = 'https://thesomni.app/privacy.html';
const TERMS_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

export default function PaywallScreen({ intentionPreview, onSubscribe, onRestore, onClose }: Props) {
  const [selectedPlan, setSelectedPlan] = useState<Plan>('annual');
  const [annualPrice, setAnnualPrice] = useState<string | null>(null);
  const [monthlyPrice, setMonthlyPrice] = useState<string | null>(null);
  const [monthlyTrialDays, setMonthlyTrialDays] = useState<number | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const offerings = await Purchases.getOfferings();
        const annualPkg = offerings.current?.availablePackages.find(p => p.packageType === 'ANNUAL');
        const monthlyPkg = offerings.current?.availablePackages.find(p => p.packageType === 'MONTHLY');
        if (!mounted) return;
        if (annualPkg) setAnnualPrice(annualPkg.product.priceString);
        if (monthlyPkg) setMonthlyPrice(monthlyPkg.product.priceString);

        // Free-trial line: only shown when the product has a free intro offer
        // AND RevenueCat confirms this user is eligible. Anything else
        // (ineligible, unknown, Android, error) leaves the paywall unchanged.
        const intro = monthlyPkg?.product.introPrice;
        if (monthlyPkg && intro && intro.price === 0) {
          const unit = intro.periodUnit;
          const n = intro.periodNumberOfUnits;
          const days = unit === 'DAY' ? n : unit === 'WEEK' ? n * 7 : null;
          if (days) {
            try {
              const id = monthlyPkg.product.identifier;
              const result = await Purchases.checkTrialOrIntroductoryPriceEligibility([id]);
              if (mounted && result[id]?.status === Purchases.INTRO_ELIGIBILITY_STATUS.INTRO_ELIGIBILITY_STATUS_ELIGIBLE) {
                setMonthlyTrialDays(days);
              }
            } catch (e) {
              console.log('[Somni] trial eligibility check failed', String(e));
            }
          }
        }
      } catch (e) {
        console.log('[Somni] paywall price fetch failed', String(e));
      }
    })();
    return () => { mounted = false; };
  }, []);

  return (
    <SafeAreaView style={s.root}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={s.inner} showsVerticalScrollIndicator={false}>
        <TouchableOpacity onPress={onClose} activeOpacity={0.6} style={s.closeWrap}>
          <Text style={s.close}>Close</Text>
        </TouchableOpacity>

        <Text style={s.eyebrow}>Your intention</Text>
        {!!intentionPreview && <Text style={s.preview}>{'"'}{intentionPreview}{'"'}</Text>}

        <View style={s.rule} />

        <Text style={s.headline}>Say it. Mean it.{'\n'}Become it.</Text>
        <Text style={s.subhead}>Record it in your own voice, choose your state, and hear it play back until it's true.</Text>

        <TouchableOpacity
          onPress={() => setSelectedPlan('annual')}
          activeOpacity={0.7}
          style={[s.planRow, selectedPlan === 'annual' && s.planRowSelected]}
        >
          <View style={s.planRowTop}>
            <Text style={[s.planName, selectedPlan === 'annual' && s.planNameSelected]}>Annual</Text>
          </View>
          <Text style={[s.planPrice, selectedPlan === 'annual' && s.planPriceSelected]}>
            {annualPrice ? `${annualPrice}/year` : 'Loading price...'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => setSelectedPlan('monthly')}
          activeOpacity={0.7}
          style={[s.planRow, selectedPlan === 'monthly' && s.planRowSelected]}
        >
          <View style={s.planRowTop}>
            <Text style={[s.planName, selectedPlan === 'monthly' && s.planNameSelected]}>Monthly</Text>
          </View>
          <Text style={[s.planPrice, selectedPlan === 'monthly' && s.planPriceSelected]}>
            {monthlyPrice ? `${monthlyPrice}/month` : 'Loading price...'}
          </Text>
          {!!monthlyTrialDays && !!monthlyPrice && (
            <Text style={[s.trialNote, selectedPlan === 'monthly' && s.trialNoteSelected]}>
              {`${monthlyTrialDays} days free, then ${monthlyPrice} a month.`}
            </Text>
          )}
        </TouchableOpacity>

        <View style={{ marginTop: 28 }}>
          <Btn label="Subscribe" onPress={() => onSubscribe(selectedPlan)} />
        </View>

        <Text style={s.finePrint}>
          Payment will be charged to your Apple ID account. Subscriptions renew automatically unless auto-renew is turned off at least 24 hours before the end of the current period. Manage or cancel anytime in your Apple ID account settings.
        </Text>

        <View style={s.legalRow}>
          <TouchableOpacity onPress={() => Linking.openURL(TERMS_URL)} activeOpacity={0.6}>
            <Text style={s.legalLink}>Terms of Use</Text>
          </TouchableOpacity>
          <Text style={s.legalDivider}>·</Text>
          <TouchableOpacity onPress={() => Linking.openURL(PRIVACY_URL)} activeOpacity={0.6}>
            <Text style={s.legalLink}>Privacy Policy</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity onPress={onRestore} activeOpacity={0.6} style={s.restoreWrap}>
          <Text style={s.restore}>Restore purchases</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0B0D' },
  inner: { paddingHorizontal: 28, paddingTop: 24, paddingBottom: 60 },
  closeWrap: { alignSelf: 'flex-end', marginBottom: 24 },
  close: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, letterSpacing: 2, textTransform: 'uppercase', textDecorationLine: 'underline' },
  eyebrow: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, letterSpacing: 2, textTransform: 'uppercase', marginBottom: 12 },
  preview: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 22, color: C.primary, lineHeight: 32, letterSpacing: 0.3, marginBottom: 20 },
  rule: { height: 1, backgroundColor: C.border, marginVertical: 28 },
  headline: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 34, color: C.primary, lineHeight: 42, marginBottom: 14 },
  subhead: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 15, color: C.secondary, lineHeight: 22, marginBottom: 24 },
  planRow: { borderWidth: 1, borderColor: C.border, backgroundColor: C.inputBg, borderRadius: 2, paddingVertical: 16, paddingHorizontal: 16, marginBottom: 12 },
  planRowSelected: { backgroundColor: C.btnBg, borderColor: C.btnBg },
  planRowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  planName: { fontFamily: 'CormorantGaramond_300Light', fontWeight: '300', fontSize: 20, color: C.primary },
  planNameSelected: { color: C.btnText },
  planPrice: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 18, color: C.primary, marginBottom: 4 },
  planPriceSelected: { color: C.btnText },
  trialNote: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 13, color: C.secondary, lineHeight: 19 },
  trialNoteSelected: { color: C.btnText },
  finePrint: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, lineHeight: 17, textAlign: 'center', marginTop: 16 },
  legalRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginTop: 14, gap: 8 },
  legalLink: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary, textDecorationLine: 'underline' },
  legalDivider: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 11, color: C.secondary },
  restoreWrap: { alignItems: 'center', marginTop: 20 },
  restore: { fontFamily: 'Inter_300Light', fontWeight: '300', fontSize: 12, color: C.secondary, textDecorationLine: 'underline' },
});