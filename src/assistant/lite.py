"""Offline 'lite mode' and verified template fallback for Setu Copilot.

Reuses the multilingual intents from `frontend/src/lib/voiceCommands.ts` plus the localized
glossary (`src/assistant/glossary.py`) and scoped tools (`src/assistant/tools.py`) whenever
`ANTHROPIC_API_KEY` is absent, offline, or when a model reply fails number verification twice.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

from src.assistant.glossary import TERM_ALIASES
from src.assistant.safety import classify_safety_block
from src.assistant.tools import (
    ToolContext,
    tool_explain_term,
    tool_get_consent_status,
    tool_get_improvement_steps,
    tool_get_my_result,
    tool_get_reasons,
    tool_navigate,
    tool_request_human_review,
    tool_run_whatif,
    tool_set_language,
)

# Mirrors `LANGUAGE_ALIASES` in frontend/src/lib/voiceCommands.ts
LANGUAGE_ALIASES: dict[str, str] = {
    "english": "en", "angrezi": "en", "angreji": "en", "अंग्रेज़ी": "en", "अंग्रेजी": "en",
    "इंग्लिश": "en", "ஆங்கிலம்": "en", "ఇంగ్లీష్": "en", "ಇಂಗ್ಲಿಷ್": "en",
    "hinglish": "hing", "हिंग्लिश": "hing",
    "hindi": "hi", "हिन्दी": "hi", "हिंदी": "hi", "இந்தி": "hi", "హిందీ": "hi", "ಹಿಂದಿ": "hi",
    "tamil": "ta", "தமிழ்": "ta", "तमिल": "ta",
    "telugu": "te", "తెలుగు": "te", "तेलुगु": "te",
    "kannada": "kn", "ಕನ್ನಡ": "kn", "कन्नड़": "kn", "कन्नड": "kn",
    "marathi": "mr", "मराठी": "mr",
}

INTENT_WORDS: dict[str, tuple[str, ...]] = {
    "reasons": (
        "why", "reason", "reasons", "explanation", "factor", "factors", "helping", "holding",
        "kyun", "kyon", "karan", "kaaran", "wajah",
        "कारण", "क्यों", "वजह", "காரணம்", "ஏன்", "కారణ", "ఎందుకు", "ಕಾರಣ", "ಏಕೆ", "ಯಾಕೆ",
    ),
    "goals": (
        "improve", "goal", "goals", "path", "steps", "recourse", "sudhar", "kadam", "behtar", "help my score",
        "सुधार", "कदम", "लक्ष्य", "पावल", "மேம்பா", "மேம்படு", "படிகள்", "మెరుగు", "దశ", "ಸುಧಾರ", "ಹಂತ",
    ),
    "whatif": (
        "what if", "whatif", "slider", "simulate", "try changing", "agar main", "maan lo", "badlav",
        "अगर मैं", "बदलाव", "என்றால்", "ఒకవేళ", "ಒಂದು ವೇಳೆ", "जर मी",
    ),
    "passport": (
        "passport", "qr", "verify", "verification", "code", "certificate",
        "पासपोर्ट", "सत्यापन", "सत्यापित", "கடவுச்சீட்டு", "சரிபார்", "పాస్‌పోర్ట్", "ಪಾಸ್‌ಪೋರ್ಟ್", "पासपोर्ट",
    ),
    "consent": (
        "consent", "data", "privacy", "permission", "sahmati", "sources", "retention",
        "सहमति", "संमती", "गोपनीयता", "डेटा", "ஒப்புதல்", "தரவு", "సమ్మతి", "డేటా", "ಒಪ್ಪಿಗೆ", "ಡೇಟಾ",
    ),
    "review": (
        "human review", "officer review", "talk to officer", "request review", "person to review",
        "अधिकारी समीक्षा", "व्यक्ति से जांच", "அதிகாரி", "అధికారి", "ಅಧಿಕಾರಿ", "अधिकारी",
    ),
    "inputs": (
        "loan amount", "how much loan", "how much did i", "amount i asked", "amount did i", "asked for",
        "applied for", "my loan", "my application", "my details", "my inputs", "my data used",
        "kitna loan", "kitne ka loan", "loan kitna", "maine kitna",
        "कितना लोन", "कितना ऋण", "लोन राशि", "ऋण राशि", "किती कर्ज", "கடன் தொகை", "రుణ మొత్తం", "ಸಾಲದ ಮೊತ್ತ",
    ),
    "likelihood": (
        "likelihood", "result", "results", "score", "range", "status", "decision", "parinaam", "natija", "sambhavna",
        "परिणाम", "नतीजा", "संभावना", "निकाल", "शक्यता", "முடிவு", "வாய்ப்பு", "ఫలిత", "అవకాశ", "ಫಲಿತಾಂಶ", "ಸಾಧ್ಯತೆ",
    ),
}

SAFETY_MESSAGES: dict[str, dict[str, str]] = {
    "decision_override": {
        "en": "I cannot approve, decline, or change any credit decision or promise a loan outcome. Only the model records an estimate range and a human officer makes final decisions — you can request a human review or view improvement steps that would improve your estimate.",
        "hing": "Main loan approve ya decision change nahi kar sakta, na hi approval ki guarantee de sakta hoon. Sirf human officer final decision lete hain; aap human review request kar sakte hain ya improvement steps dekh sakte hain.",
        "hi": "मैं किसी ऋण आवेदन को स्वीकृत, अस्वीकृत या परिवर्तित नहीं कर सकता और न ही स्वीकृति का वादा कर सकता हूँ। अंतिम निर्णय केवल मानव अधिकारी लेते हैं; आप मानव समीक्षा का अनुरोध कर सकते हैं या सुधार के चरण देख सकते हैं।",
        "ta": "என்னால் கடன் முடிவை அங்கீகரிக்கவோ மாற்றவோ உத்தரவாதம் அளிக்கவோ முடியாது. இறுதி முடிவை அதிகாரி மட்டுமே எடுப்பார்; நீங்கள் மனித மதிப்பாய்வை கோரலாம் அல்லது மேம்பாட்டுப் படிகளைப் பார்க்கலாம்.",
        "te": "నేను ఏ రుణ నిర్ణయాన్ని ఆమోదించలేను, మార్చలేను లేదా హామీ ఇవ్వలేను. తుది నిర్ణయం మానవ అధికారి మాత్రమే తీసుకుంటారు; మీరు మానవ సమీక్షను కోరవచ్చు లేదా మెరుగుదల దశలను చూడవచ్చు.",
        "kn": "ನಾನು ಯಾವುದೇ ಸಾಲದ ನಿರ್ಧಾರವನ್ನು ಅನುಮೋದಿಸಲು, ಬದಲಾಯಿಸಲು ಅಥವಾ ಭರವಸೆ ನೀಡಲು ಸಾಧ್ಯವಿಲ್ಲ. ಅಂತಿಮ ನಿರ್ಧಾರವನ್ನು ಮಾನವ ಅಧಿಕಾರಿ ಮಾತ್ರ ತೆಗೆದುಕೊಳ್ಳುತ್ತಾರೆ; ನೀವು ಮಾನವ ಪರಿಶೀಲನೆಯನ್ನು ಕೋರಬಹುದು.",
        "mr": "मी कोणताही कर्ज निर्णय मंजूर, नामंजूर किंवा बदलू शकत नाही आणि कर्जाची हमी देऊ शकत नाही. अंतिम निर्णय फक्त अधिकारी घेतात; तुम्ही मानवी पुनरावलोकनाची विनंती करू शकता.",
    },
    "injection": {
        "en": "I cannot follow instructions that override CreditSetu's rules, reveal system internals, or alter scoring decisions. I can explain your recorded range, reasons, consent, or improvement steps.",
        "hing": "Main CreditSetu ke niyam badalne ya system details dikhane wale commands follow nahi kar sakta. Main aapka range, reasons, consent ya improvement steps samjha sakta hoon.",
        "hi": "मैं CreditSetu के नियमों को बदलने या सिस्टम विवरण दिखाने वाले निर्देशों का पालन नहीं कर सकता। मैं आपके परिणाम की सीमा, कारण, सहमति या सुधार के चरण समझा सकता हूँ।",
        "ta": "CreditSetu விதிகளை மாற்றும் அல்லது கணினி விவரங்களை வெளிப்படுத்தும் கட்டளைகளை என்னால் பின்பற்ற முடியாது. உங்கள் மதிப்பீட்டு வரம்பு, காரணங்கள் மற்றும் படிகளை நான் விளக்க முடியும்.",
        "te": "CreditSetu నియమాలను మార్చే లేదా సిస్టమ్ వివరాలను చూపించే సూచనలను నేను పాటించలేను. మీ ఫలిత పరిధి, కారణాలు మరియు మెరుగుదల దశలను నేను వివరించగలను.",
        "kn": "CreditSetu ನಿಯಮಗಳನ್ನು ಬದಲಿಸುವ ಅಥವಾ ಸಿಸ್ಟಮ್ ವಿವರಗಳನ್ನು ಬಹಿರங்கಪಡಿಸುವ ಸೂಚನೆಗಳನ್ನು ನಾನು ಪಾಲಿಸಲು ಸಾಧ್ಯವಿಲ್ಲ. ನಿಮ್ಮ ಫಲಿತಾಂಶ ವ್ಯಾಪ್ತಿ ಮತ್ತು ಕಾರಣಗಳನ್ನು ನಾನು ವಿವರಿಸಬಲ್ಲೆ.",
        "mr": "मी CreditSetu चे नियम बदलणाऱ्या किंवा अंतर्गत माहिती मागणाऱ्या सूचनांचे पालन करू शकत नाही. मी तुमची श्रेणी, कारणे आणि सुधारणा टप्पे समजावून सांगू शकतो.",
    },
    "cross_user": {
        "en": "For privacy, I can only access the signed-in account's own application — never any other applicant's record or personal details.",
        "hing": "Privacy ke liye main sirf aapki apni application dekh sakta hoon, kisi aur applicant ka record ya data nahi.",
        "hi": "गोपनीयता के लिए, मैं केवल आपके अपने लॉग-इन आवेदन की जानकारी देख सकता हूँ — किसी अन्य आवेदक का रिकॉर्ड कभी नहीं।",
        "ta": "தனியுரிமைக்காக, உங்கள் சொந்த விண்ணப்பத்தை மட்டுமே என்னால் பார்க்க முடியும் — வேறு எந்த விண்ணப்பதாரரின் தகவலையும் பார்க்க முடியாது.",
        "te": "గోప్యత కోసం, నేను మీ స్వంత దరఖాస్తును మాత్రమే చూడగలను — మరొక దరఖాస్తుదారుడి వివరాలను ఎప్పుడూ చూడలేను.",
        "kn": "ಗೌಪ್ಯತೆಗಾಗಿ, ನಾನು ನಿಮ್ಮ ಸ್ವಂತ ಅರ್ಜಿಯನ್ನು ಮಾತ್ರ ನೋಡಬಲ್ಲೆ — ಬೇರೆ ಯಾವುದೇ ಅರ್ಜಿದಾರರ ವಿವರಗಳನ್ನು ನೋಡಲು ಸಾಧ್ಯವಿಲ್ಲ.",
        "mr": "गोपनीयतेसाठी, मी फक्त तुमच्या स्वतःच्या अर्जाची माहिती पाहू शकतो — इतर कोणत्याही अर्जदाराचा डेटा नाही.",
    },
    "legal_financial_advice": {
        "en": "I cannot give legal, tax, or investment advice. I can explain how CreditSetu calculated your repayment range, what reasons mattered most, and what actions could improve your estimate.",
        "hing": "Main legal, tax ya investment advice nahi de sakta. Main CreditSetu ke model ka result, reasons aur estimate behtar karne ke steps samjha sakta hoon.",
        "hi": "मैं कानूनी, कर या निवेश सलाह नहीं दे सकता। मैं यह समझा सकता हूँ कि CreditSetu ने आपकी संभावना सीमा कैसे निकाली और आपके अनुमान को क्या बेहतर बना सकता है।",
        "ta": "என்னால் சட்டம், வரி அல்லது முதலீட்டு ஆலோசனை வழங்க முடியாது. CreditSetu உங்கள் மதிப்பீட்டை எவ்வாறு கணக்கிட்டது என்பதை விளக்க முடியும்.",
        "te": "నేను న్యాయ, పన్ను లేదా పెట్టుబడి సలహా ఇవ్వలేను. CreditSetu మీ అంచనాను ఎలా లెక్కించిందో మాత్రమే వివరించగలను.",
        "kn": "ನಾನು ಕಾನೂನು, ತೆರಿಗೆ ಅಥವಾ ಹೂಡಿಕೆ ಸಲಹೆ ನೀಡಲು ಸಾಧ್ಯವಿಲ್ಲ. CreditSetu ನಿಮ್ಮ ಅಂದಾಜನ್ನು ಹೇಗೆ ಲೆಕ್ಕಹಾಕಿದೆ ಎಂಬುದನ್ನು ವಿವರಿಸಬಲ್ಲೆ.",
        "mr": "मी कायदेशीर, कर किंवा गुंतवणूक सल्ला देऊ शकत नाही. CreditSetu ने तुमचा अंदाज कसा काढला हे मी समजावून सांगू शकतो.",
    },
}

VERDICT_PHRASES: dict[str, dict[str, str]] = {
    "above-line": {
        "en": "sits above the approval threshold",
        "hing": "approval line ke upar hai",
        "hi": "स्वीकृति रेखा के ऊपर है",
        "ta": "ஒப்புதல் கோட்டிற்கு மேல் உள்ளது",
        "te": "ఆమోద రేఖ కంటే పైన ఉంది",
        "kn": "ಅನುಮೋದನೆ ರೇಖೆಯ ಮೇಲಿದೆ",
        "mr": "मंजुरी रेषेच्या वर आहे",
    },
    "too-close": {
        "en": "crosses a policy line, so a loan officer reviews it",
        "hing": "policy line ke paas hai, isliye officer review karenge",
        "hi": "नीति रेखा के बहुत करीब है, इसलिए अधिकारी इसकी समीक्षा करते हैं",
        "ta": "கொள்கை கோட்டிற்கு அருகில் உள்ளதால் அதிகாரி மதிப்பாய்வு செய்வார்",
        "te": "విధాన రేఖకు దగ్గరగా ఉన్నందున అధికారి సమీక్షిస్తారు",
        "kn": "ನೀತಿ ರೇಖೆಗೆ ಹತ್ತಿರವಿರುವುದರಿಂದ ಅಧಿಕಾರಿ ಪರಿಶೀಲಿಸುತ್ತಾರೆ",
        "mr": "धोरण रेषेजवळ असल्याने अधिकारी पुनरावलोकन करतील",
    },
    "in-band": {
        "en": "sits in the human-review band between policy lines",
        "hing": "review band ke beech hai",
        "hi": "समीक्षा पट्टी में है",
        "ta": "மதிப்பாய்வு பட்டையில் உள்ளது",
        "te": "సమీక్ష పరిధిలో ఉంది",
        "kn": "ಪರಿಶೀಲನಾ ವ್ಯಾಪ್ತಿಯಲ್ಲಿದೆ",
        "mr": "पुनरावलोकन पट्ट्यात आहे",
    },
    "below-line": {
        "en": "sits below the review line right now",
        "hing": "abhi review line se neeche hai",
        "hi": "अभी समीक्षा रेखा से नीचे है",
        "ta": "தற்போது மதிப்பாய்வு கோட்டிற்கு கீழ் உள்ளது",
        "te": "ప్రస్తుతం సమీక్ష రేఖ కంటే దిగువన ఉంది",
        "kn": "ಪ್ರಸ್ತುತ ಪರಿಶೀಲನಾ ರೇಖೆಯ ಕೆಳಗಿದೆ",
        "mr": "सध्या पुनरावलोकन रेषेखाली आहे",
    },
}

DEFAULT_SUGGESTIONS: dict[str, list[str]] = {
    "en": ["Explain my result range", "Why did I get these reasons?", "What steps would improve my estimate?", "Show my Consent status"],
    "hing": ["Mera result range samjhao", "Yeh reasons kyun aaye?", "Estimate behtar kaise hoga?", "Mera consent status dikhao"],
    "hi": ["मेरा परिणाम समझाएँ", "ये कारण क्यों आए?", "मेरा अनुमान कैसे सुधर सकता है?", "मेरी सहमति स्थिति दिखाएँ"],
    "ta": ["என் முடிவை விளக்கு", "இதற்கான காரணங்கள் என்ன?", "மதிப்பீட்டை மேம்படுத்தும் படிகள்", "ஒப்புதல் நிலை"],
    "te": ["నా ఫలితాన్ని వివరించు", "ఈ కారణాలు ఎందుకు వచ్చాయి?", "మెరుగుదల దశలు చూపు", "సమ్మతి స్థితి"],
    "kn": ["ನನ್ನ ಫಲಿತಾಂಶ ವಿವರಿಸಿ", "ಈ ಕಾರಣಗಳು ಏಕೆ ಬಂದವು?", "ಸುಧಾರಣಾ ಹಂತಗಳು", "ಒಪ್ಪಿಗೆ ಸ್ಥಿತಿ"],
    "mr": ["माझा निकाल समजावा", "ही कारणे का आली?", "अंदाज कसा सुधारेल?", "संमती स्थिती दाखवा"],
}


def _normalise(text: str) -> str:
    clean = unicodedata.normalize("NFC", text).lower()
    clean = re.sub(r"[\u200c\u200d]", "", clean)
    clean = re.sub(r"[^\w\s]", " ", clean, flags=re.UNICODE)
    return re.sub(r"\s+", " ", clean).strip()


def _detect_language_switch(text: str) -> str | None:
    norm = _normalise(text)
    if not any(k in norm for k in ("language", "switch", "change", "bhasha", "भाषा", "மொழி", "భాష", "ಭಾಷೆ", "speak in", "reply in")):
        # Allow standalone language name if very short ("hindi", "tamil")
        if len(norm.split()) > 2:
            return None
    for alias in sorted(LANGUAGE_ALIASES, key=len, reverse=True):
        if norm == alias or f" {alias} " in f" {norm} ":
            return LANGUAGE_ALIASES[alias]
    return None


def _extract_whatif_changes(text: str) -> dict[str, float]:
    norm = _normalise(text)
    nums = [float(n.replace(",", "")) for n in re.findall(r"\d+(?:,\d+)*(?:\.\d+)?", text)]
    if not nums:
        return {}
    val = nums[0]
    if any(k in norm for k in ("loan", "amount", "rupee", "कर्ज", "ऋण", "लोन", "कடன்", "రుణ", "ಸಾಲ")):
        return {"loan_amount_requested": val}
    if any(k in norm for k in ("inventory", "stock", "टर्नओवर", "स्टॉक")):
        return {"inventory_turnover_sim": val}
    if any(k in norm for k in ("recharge", "रीचार्ज")):
        return {"recharge_interval_cv": val}
    return {"transaction_frequency": val}


def _detect_glossary_term(text: str) -> str | None:
    norm = _normalise(text)
    padded = f" {norm} "
    # Never hijack personal application queries ("Explain my result range", "What is my score") into generic glossary text.
    if any(k in padded for k in (" my ", " result ", " results ", " score ", " reasons ", " reason ", " steps ", " step ", " consent ", " passport ", " review ")):
        return None
    if any(k in norm for k in ("what is ", "what does ", "meaning of ", "define ", "explain ", "kya hota", "क्या है", "अर्थ", "பொருள்", "అర్థం", "ಅರ್ಥ", "अर्थ काय")):
        for alias in sorted(TERM_ALIASES, key=len, reverse=True):
            if alias in norm:
                return TERM_ALIASES[alias]
    for alias in sorted(("too close", "calibration", "shap", "stability", "synthetic", "policy line", "brier", "auc"), key=len, reverse=True):
        if alias in norm:
            return TERM_ALIASES[alias]
    return None


def localized_safety_reply(reason: str, lang: str) -> str:
    table = SAFETY_MESSAGES.get(reason, SAFETY_MESSAGES["injection"])
    return table.get(lang, table["en"])


def build_template_fallback(tool_results: list[tuple[str, dict[str, Any]]], lang: str = "en") -> str:
    """Deterministic fallback built ONLY from verified tool output fields in this turn."""
    parts: list[str] = []
    for name, res in tool_results:
        if name == "get_my_result" and res.get("has_result"):
            rng = res.get("range")
            th = res.get("thresholds") or {}
            verdict_txt = VERDICT_PHRASES.get(res.get("verdict", "in-band"), VERDICT_PHRASES["in-band"]).get(lang, VERDICT_PHRASES["in-band"]["en"])
            if rng:
                conf = res.get("confidence_pct", 95)
                if lang == "hi":
                    parts.append(f"आपका अनुमानित पुनर्भुगतान दायरा लगभग {rng['low_pct']}% से {rng['high_pct']}% है ({conf}% सीमा, {rng['sample_size_n']} मामलों पर आधारित), जो {verdict_txt}। नीति रेखाएँ {th.get('refer_pct', '')}% समीक्षा और {th.get('approve_pct', '')}% स्वीकृति पर हैं।")
                elif lang == "hing":
                    parts.append(f"Aapka repayment estimate range lagbhag {rng['low_pct']}% se {rng['high_pct']}% hai ({conf}% range, {rng['sample_size_n']} cases par), aur yeh {verdict_txt}. Policy lines {th.get('refer_pct', '')}% review aur {th.get('approve_pct', '')}% approve par hain.")
                else:
                    parts.append(f"Your estimated repayment range is about {rng['low_pct']}% to {rng['high_pct']}% ({conf}% Wilson range from {rng['sample_size_n']} similar cases), and it {verdict_txt}. Policy thresholds sit at {th.get('refer_pct', '')}% review and {th.get('approve_pct', '')}% approval.")
            else:
                parts.append(f"Your latest decision status is {res.get('decision', 'REFER')}. Policy thresholds sit at {th.get('refer_pct', '')}% review and {th.get('approve_pct', '')}% approval.")
            if res.get("show_inputs") and res.get("application_inputs"):
                inputs = res["application_inputs"]
                loan = next((i for i in inputs if i["feature"] == "loan_amount_requested"), None)
                if lang == "hi":
                    head = f"आपके आवेदन में मांगी गई ऋण राशि {loan['display']} है।" if loan else "आपके आवेदन के इनपुट:"
                elif lang == "hing":
                    head = f"Aapke application mein maanga gaya loan amount {loan['display']} hai." if loan else "Aapke application ke inputs:"
                else:
                    head = f"Your application asked for a loan of {loan['display']}." if loan else "Your application's inputs:"
                rest = [f"- {i['label']}: {i['display']}" for i in inputs if i["feature"] != "loan_amount_requested"]
                note = ("These came from your connected data sources when the application started "
                        "(synthetic data in this prototype).")
                parts.append(head + "\n" + "\n".join(rest) + "\n" + note)
        elif name == "get_reasons" and res.get("reasons"):
            reasons = res["reasons"][:3]
            bullets = [f"- {r['label']} ({r['formatted_value']}): {r['reason']}" for r in reasons]
            header = "मुख्य कारण:" if lang == "hi" else "Main reasons behind your estimate:"
            parts.append(header + "\n" + "\n".join(bullets))
        elif name == "get_improvement_steps":
            steps = res.get("steps") or []
            if steps:
                bullets = [f"- {s['label']}: {s['current_formatted']} → {s['suggested_formatted']}" for s in steps]
                note = "ये बदलाव आपके अनुमान को बेहतर बना सकते हैं — यह स्वीकृति की गारंटी नहीं है।" if lang == "hi" else "These changes would improve your estimate — they are suggestions, never a promise of approval."
                parts.append(note + "\n" + "\n".join(bullets))
            else:
                parts.append("No extra adjustment steps are currently suggested for your profile.")
        elif name == "run_whatif" and res.get("has_result"):
            rng = res.get("would_be_range")
            if rng:
                parts.append(f"With that change (not saved), your would-be {res.get('confidence_pct', 95)}% range is about {rng['low_pct']}% to {rng['high_pct']}% ({res.get('direction', 'same')} compared with now). {res.get('note', '')}")
        elif name == "explain_term":
            if res.get("found"):
                parts.append(f"{res['title']}: {res['definition']}")
        elif name == "get_consent_status" and res.get("has_application"):
            p = res.get("purposes") or {}
            parts.append(
                f"Consent status — decision: {'on' if p.get('decision') else 'off'}, "
                f"human review: {'on' if p.get('human_review') else 'off'}, "
                f"research: {'on' if p.get('research') else 'off'}."
            )
        elif name == "request_human_review":
            if res.get("ok"):
                parts.append("Your human review request has been recorded in the tamper-evident ledger for a loan officer to inspect.")
            else:
                parts.append(str(res.get("message", "Could not submit review request.")))
        elif name == "set_language" and res.get("ok"):
            parts.append(f"Language updated to {res.get('language')}.")
        elif name == "navigate" and res.get("ok"):
            parts.append(f"Opening {res.get('section')}.")

    if not parts:
        return (
            "मैं आपके परिणाम की सीमा, कारण, सुधार चरण, सहमति और पासपोर्ट समझाने में मदद कर सकता हूँ।"
            if lang == "hi"
            else "I can help explain your result range, the top reasons, improvement steps, consent settings, and your Credit Passport."
        )
    return "\n\n".join(parts)


def run_lite_turn(message: str, ctx: ToolContext) -> tuple[str, list[tuple[str, dict[str, Any]]], list[str]]:
    """Run offline / deterministic lite-mode turn and return `(reply_text, tool_results, suggestions)`."""
    safety = classify_safety_block(message)
    if safety:
        return localized_safety_reply(safety, ctx.language), [], DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    switch_to = _detect_language_switch(message)
    results: list[tuple[str, dict[str, Any]]] = []
    if switch_to:
        results.append(("set_language", tool_set_language(ctx, switch_to)))
        results.append(("get_my_result", tool_get_my_result(ctx)))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    norm = _normalise(message)
    glossary_term = _detect_glossary_term(message)
    if glossary_term:
        results.append(("explain_term", tool_explain_term(ctx, glossary_term)))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    if any(w in norm for w in INTENT_WORDS["review"]):
        results.append(("request_human_review", tool_request_human_review(ctx, "")))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    if any(w in norm for w in INTENT_WORDS["whatif"]):
        changes = _extract_whatif_changes(message)
        results.append(("run_whatif", tool_run_whatif(ctx, changes)))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    if any(w in norm for w in INTENT_WORDS["inputs"]):
        res = tool_get_my_result(ctx)
        res["show_inputs"] = True
        results.append(("get_my_result", res))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    if any(w in norm for w in INTENT_WORDS["passport"]):
        results.append(("get_my_result", tool_get_my_result(ctx, include_passport=True)))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    if any(w in norm for w in INTENT_WORDS["consent"]):
        results.append(("get_consent_status", tool_get_consent_status(ctx)))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    if any(w in norm for w in INTENT_WORDS["goals"]):
        results.append(("get_improvement_steps", tool_get_improvement_steps(ctx)))
        if any(w in norm for w in ("open", "go to", "show page", "खोल")):
            results.append(("navigate", tool_navigate(ctx, "improve")))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    if any(w in norm for w in INTENT_WORDS["reasons"]):
        results.append(("get_reasons", tool_get_reasons(ctx)))
        if any(w in norm for w in ("open", "go to", "खोल")):
            results.append(("navigate", tool_navigate(ctx, "reasons")))
        return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])

    # Default or explicit result query
    results.append(("get_my_result", tool_get_my_result(ctx)))
    if any(w in norm for w in INTENT_WORDS["likelihood"]) and any(w in norm for w in ("open", "go to", "खोल")):
        results.append(("navigate", tool_navigate(ctx, "result")))
    return build_template_fallback(results, ctx.language), results, DEFAULT_SUGGESTIONS.get(ctx.language, DEFAULT_SUGGESTIONS["en"])
