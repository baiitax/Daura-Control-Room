/**
 * Bilingual EN/HA dictionary (PRD FR-1.6) — instant top-right toggle swaps
 * every label with no reload. Hausa strings match the USSD gateway prompts
 * so an agent hears/reads the same words on both channels.
 */
'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type Lang = 'en' | 'ha';

const LANG_KEY = 'daura.lang';

export const STRINGS = {
  en: {
    // header / badge
    syncSynced: 'Online — Synced',
    syncPending: (n: number) => `${n} Report${n === 1 ? '' : 's'} Saved Locally`,
    syncSyncing: 'Syncing…',
    syncWeak: 'Weak Signal — Tap to Send via SMS',
    syncFailed: (n: number) => `${n} item${n === 1 ? '' : 's'} need attention`,
    confirmed: 'Confirmed by HQ',
    sendViaSms: 'Send via SMS',
    logout: 'Log out',
    // checklist
    checkIn: 'Check In',
    inecArrived: 'INEC Arrived',
    votingStarted: 'Voting Started',
    middayTurnout: 'Midday Turnout',
    countingStarted: 'Counting Started',
    submitResult: 'Submit Result',
    resultPending: 'Awaiting upload',
    resultDone: 'Submitted',
    checklistTitle: 'Today’s checklist',
    middayPrompt: 'Midday turnout estimate (voters)',
    cancel: 'Cancel',
    save: 'Save',
    waitingLocation: 'Getting GPS location…',
    // login
    loginTitle: 'Daura Command',
    loginSubtitle: 'Field Agent · Daura Zone',
    phone: 'Phone number',
    pin: '6-digit PIN',
    signIn: 'Sign In',
    loggingIn: 'Signing in…',
    loginError: 'Login failed',
    // result form
    resultTitle: 'Form EC8A Result',
    registered: 'Registered Voters',
    accredited: 'Accredited Voters',
    validVotes: 'Valid Votes',
    rejected: 'Rejected Ballots',
    apc: 'APC',
    pdp: 'PDP',
    nnpp: 'NNPP',
    lp: 'LP',
    others: 'Others',
    autoSumOver:
      'Warning: Valid + Rejected exceeds Accredited — check your figures',
    partySumWarn: 'Party scores do not add up to Valid Votes',
    ready: (kb: number) => `${kb} KB Ready`,
    capturePhoto: 'Capture Form EC8A Photo',
    retake: 'Retake photo',
    guidedOverlay:
      'Place all four corners of Form EC8A inside the box, then capture',
    accreditedOverRegistered:
      'Warning: Accredited exceeds Registered Voters — check your figures',
    galleryPick: 'Choose from gallery instead',
    cameraBlocked: 'Camera unavailable — opening the gallery instead',
    usePhoto: 'Use this photo',
    keypadDone: 'Done',
    submit: 'Submit Result',
    submitting: 'Preparing…',
    smsPrefill: 'Send via SMS instead',
    photoRequired: 'A photo of the signed Form EC8A is required',
    // SOS
    sosTitle: 'Emergency / Report Incident',
    sosBar: 'SOS · Report Incident',
    sosNote: 'Short note (optional)',
    sosPhoto: 'Attach photo (optional)',
    sosVoice: 'Record voice note (optional)',
    stopRecording: 'Stop recording',
    recording: 'Recording…',
    sendSos: 'Send Alert',
    sosQueued: 'Alert saved — will send when possible',
    bvasFailure: 'BVAS Failure',
    lateInec: 'Late INEC Arrival',
    thuggery: 'Thuggery / Disruption',
    voteBuying: 'Vote Buying',
    tampering: 'Result Tampering Attempt',
    intimidation: 'Agent Intimidation',
    close: 'Close',
    queuedOk: 'Saved — syncing when online',
    // outbox drawer (P1-3)
    outboxTitle: 'Outbox — needs attention',
    outboxPendingNote: (n: number) => `${n} waiting to sync`,
    retryOne: 'Retry',
    retryAll: 'Retry all failed',
    outboxEmpty: 'Nothing failed — everything delivered',
    kindStatus: 'Milestone check-in',
    kindSos: 'SOS alert',
    kindResult: 'Form EC8A result',
    errLabel: 'Error',
    // submission receipt (P1-4)
    receiptTitle: 'Submitted to HQ',
    receiptNoFlags: 'No anomaly flags',
    lastSubmitted: 'Last submitted',
    copyHash: 'Copy hash',
    copied: 'Copied',
    statusSUBMITTED: 'Awaiting clerk',
    statusVERIFIED: 'Verified',
    statusREJECTED: 'Blurry — retake needed',
    statusFLAGGED: 'Dispute flagged',
    statusSUPERSEDED: 'Superseded',
  },
  ha: {
    syncSynced: 'An Haɗe — An Tabbatar',
    syncPending: (n: number) => `An Ajiye ${n} Rahoto a Wuri`,
    syncSyncing: 'Ana Tattara…',
    syncWeak: 'Siginali Rauni — Danna a Tura ta SMS',
    syncFailed: (n: number) => `${n} abu na buƙatar gyara`,
    confirmed: 'An Tabbatar da HQ',
    sendViaSms: 'Tura ta SMS',
    logout: 'Fita',
    checkIn: 'Shiga Aiki',
    inecArrived: 'INC ya iso',
    votingStarted: "Kuri'a ta fara",
    middayTurnout: 'Gungun Kuri’a (Tsakar Yini)',
    countingStarted: 'Ƙididdiga ta fara',
    submitResult: 'Tura Sakamako',
    resultPending: 'A jiran turawa',
    resultDone: 'An tura',
    checklistTitle: 'Jerin aikin yau',
    middayPrompt: 'Kimanin kuri’a na tsakar yini',
    cancel: 'Sokewa',
    save: 'Ajiye',
    waitingLocation: 'Ana neman wuri (GPS)…',
    loginTitle: 'Daura Command',
    loginSubtitle: 'Wakilan Kuri’a · Daura Zone',
    phone: 'Lambon waya',
    pin: 'PIN na widda',
    signIn: 'Shiga',
    loggingIn: 'Ana shiga…',
    loginError: 'Shiga ba ya yi',
    resultTitle: 'Sakamako na Form EC8A',
    registered: 'Adadin wanda aka rajista',
    accredited: 'Wanda aka yarda da shi',
    validVotes: "Kuri'a masu kyau",
    rejected: "Kuri'a masu ƙarya",
    apc: 'APC',
    pdp: 'PDP',
    nnpp: 'NNPP',
    lp: 'LP',
    others: 'Wasu',
    autoSumOver:
      'Gargaɗi: Masu kyau + ƙarya sun wuce wanda aka yarda — duba lambobinka',
    partySumWarn: "Lambobin 'yan kariya ba sa daidai wa 'Kuri'a masu kyau",
    ready: (kb: number) => `${kb} KB a shirye`,
    capturePhoto: 'Danno hoton Form EC8A',
    retake: 'Sake dauko hoton',
    guidedOverlay:
      'Sa duk kunnuwa huɗu na Form EC8A a cikin akwatin, sannan danno',
    accreditedOverRegistered:
      'Gargaɗi: Adadin wanda aka yarda ya wuce na wanda aka rajista — duba lambobinka',
    galleryPick: 'Zaɓi hoton daga galari maimakon',
    cameraBlocked: 'Hota ba ta samu — ana buɗe galari maimakon',
    usePhoto: 'Amfani da wannan hoton',
    keypadDone: 'Gama',
    submit: 'Tura Sakamako',
    submitting: 'Ana shirya…',
    smsPrefill: 'Tura ta SMS maimakon',
    photoRequired: 'Ana buƙatar hoton lamban EC8A da aka sanya hannu',
    sosTitle: 'Gaggawa / Bayar da Rahoto',
    sosBar: 'SOS · Bayar da Rahoto',
    sosNote: 'Takardar gajera (ba za a iya amfani ba)',
    sosPhoto: 'Haɗa hota (ba za a iya amfani ba)',
    sosVoice: 'Rikodi murya (ba za a iya amfani ba)',
    stopRecording: 'Tsaya rikodi',
    recording: 'Ana rikodi…',
    sendSos: 'Aika Gargadi',
    sosQueued: 'An ajiye gargadi — za a aika lokacin da za a iya',
    bvasFailure: 'BVAS ya kasa',
    lateInec: 'INC ya yi da jinkiri',
    thuggery: 'Taurin dan Adam',
    voteBuying: "Sayen kuri'a",
    tampering: 'Canza sakamako',
    intimidation: 'Tsoron wakilin kuri’a',
    close: 'Rufe',
    queuedOk: 'An ajiye — za a tattara lokacin da yanar gizo ya samu',
    // outbox drawer (P1-3)
    outboxTitle: 'Ajiyar bayanai — ana bu\u00e2kar gyara',
    outboxPendingNote: (n: number) => `${n} a jiran turawa`,
    retryOne: 'Sake aikawa',
    retryAll: 'Sake duk da ya gaza',
    outboxEmpty: 'Babu wanda ya gaza \u2014 an kai duk bayanai',
    kindStatus: 'Matakin shiga',
    kindSos: '\u00faar SOS',
    kindResult: 'Form EC8A',
    errLabel: 'Kuskure',
    // submission receipt (P1-4)
    receiptTitle: 'An tura zuwa HQ',
    receiptNoFlags: 'Babu alaman ba ladi',
    lastSubmitted: 'Ƙarshe da aka tura',
    copyHash: 'Kwafa hash',
    copied: 'An kwafa',
    statusSUBMITTED: 'A jiran na\u0161ura',
    statusVERIFIED: 'An tabbatar',
    statusREJECTED: 'Ba a karantawa \u2014 sake dauko',
    statusFLAGGED: 'An yi alamar batsa',
    statusSUPERSEDED: 'An canza da sabo',
  },
} as const;

export type StringKey = keyof (typeof STRINGS)['en'];

export type Translate = (key: StringKey, ...args: never[]) => string;

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: StringKey) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>('en');

  useEffect(() => {
    const stored = window.localStorage.getItem(LANG_KEY);
    if (stored === 'ha' || stored === 'en') setLangState(stored);
  }, []);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    window.localStorage.setItem(LANG_KEY, next);
    document.documentElement.lang = next;
  }, []);

  const t = useCallback(
    (key: StringKey): string => {
      const entry = STRINGS[lang][key];
      return typeof entry === 'function' ? (entry as () => string)() : entry;
    },
    [lang],
  );

  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside I18nProvider');
  return value;
}

/** Numeric-aware translate for entries with parameters (e.g. badge counts). */
export function useT() {
  const { lang } = useI18n();
  return useCallback(
    (key: StringKey, n?: number): string => {
      const entry = STRINGS[lang][key];
      if (typeof entry === 'function') {
        return (entry as (count: number) => string)(n ?? 0);
      }
      return entry;
    },
    [lang],
  );
}
