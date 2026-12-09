"""The emails the sign-up and password-reset flows send, in every app locale.

Three messages:
  * register -- the code that proves the address when creating an account;
  * reset    -- the code for "Forgot password";
  * exists   -- sent INSTEAD of a code when someone asks to register an address that already
                has an account. The API answers both cases identically (it must not reveal
                which addresses are registered); only the owner of the inbox learns the truth.

Every message says how long the code lives and to ignore the email if it was not them.
`{code}` and `{minutes}` are filled by render(); a locale without a translation falls back to
English. The keys match frontend/src/locales/*.json (en, hi, hing, kn, mr, ta, te).
"""

from __future__ import annotations

KINDS = ("register", "reset", "exists")

TEMPLATES: dict[str, dict[str, tuple[str, str]]] = {
    "en": {
        "register": (
            "Your CreditSetu sign-up code",
            "Hello,\n\nYour code to create your CreditSetu account is:\n\n    {code}\n\n"
            "It expires in {minutes} minutes. Do not share it with anyone; CreditSetu staff will "
            "never ask for it.\n\nIf this wasn't you, ignore this email. No account is created "
            "without the code.\n\n- CreditSetu",
        ),
        "reset": (
            "Your CreditSetu password reset code",
            "Hello,\n\nYour code to reset your CreditSetu password is:\n\n    {code}\n\n"
            "It expires in {minutes} minutes. Do not share it with anyone.\n\nIf this wasn't "
            "you, ignore this email. Your password stays the same.\n\n- CreditSetu",
        ),
        "exists": (
            "Your CreditSetu account",
            "Hello,\n\nSomeone (maybe you) tried to create a CreditSetu account with this email "
            "address. It already has an account: sign in, or choose \"Forgot password?\" on the "
            "sign-in page to set a new password.\n\nIf this wasn't you, ignore this email. "
            "Nothing has changed.\n\n- CreditSetu",
        ),
    },
    "hi": {
        "register": (
            "आपका CreditSetu साइन-अप कोड",
            "नमस्ते,\n\nCreditSetu पर खाता बनाने के लिए आपका कोड है:\n\n    {code}\n\n"
            "यह कोड {minutes} मिनट में समाप्त हो जाएगा। इसे किसी के साथ साझा न करें; CreditSetu "
            "का कोई कर्मचारी इसे कभी नहीं माँगेगा।\n\nअगर यह आपने नहीं किया, तो इस ईमेल को "
            "अनदेखा करें। कोड के बिना कोई खाता नहीं बनता।\n\n- CreditSetu",
        ),
        "reset": (
            "आपका CreditSetu पासवर्ड रीसेट कोड",
            "नमस्ते,\n\nअपना CreditSetu पासवर्ड बदलने के लिए आपका कोड है:\n\n    {code}\n\n"
            "यह कोड {minutes} मिनट में समाप्त हो जाएगा। इसे किसी के साथ साझा न करें।\n\n"
            "अगर यह आपने नहीं किया, तो इस ईमेल को अनदेखा करें। आपका पासवर्ड नहीं बदलेगा।"
            "\n\n- CreditSetu",
        ),
        "exists": (
            "आपका CreditSetu खाता",
            "नमस्ते,\n\nकिसी ने (शायद आपने) इस ईमेल पते से CreditSetu खाता बनाने की कोशिश की। "
            "इस पते पर पहले से एक खाता है: साइन इन करें, या नया पासवर्ड सेट करने के लिए साइन-इन "
            "पेज पर \"पासवर्ड भूल गए?\" चुनें।\n\nअगर यह आपने नहीं किया, तो इस ईमेल को अनदेखा "
            "करें। कुछ नहीं बदला है।\n\n- CreditSetu",
        ),
    },
    "hing": {
        "register": (
            "Aapka CreditSetu sign-up code",
            "Namaste,\n\nCreditSetu par account banane ke liye aapka code hai:\n\n    {code}\n\n"
            "Yeh code {minutes} minute mein expire ho jayega. Ise kisi ke saath share na karein; "
            "CreditSetu ka koi bhi staff ise kabhi nahi maangega.\n\nAgar yeh aapne nahi kiya, "
            "to is email ko ignore karein. Code ke bina koi account nahi banta.\n\n- CreditSetu",
        ),
        "reset": (
            "Aapka CreditSetu password reset code",
            "Namaste,\n\nApna CreditSetu password badalne ke liye aapka code hai:\n\n    {code}\n\n"
            "Yeh code {minutes} minute mein expire ho jayega. Ise kisi ke saath share na karein."
            "\n\nAgar yeh aapne nahi kiya, to is email ko ignore karein. Aapka password nahi "
            "badlega.\n\n- CreditSetu",
        ),
        "exists": (
            "Aapka CreditSetu account",
            "Namaste,\n\nKisi ne (shayad aapne) is email address se CreditSetu account banane ki "
            "koshish ki. Is address par pehle se ek account hai: sign in karein, ya naya password "
            "set karne ke liye sign-in page par \"Password bhool gaye?\" chunein.\n\nAgar yeh "
            "aapne nahi kiya, to is email ko ignore karein. Kuch nahi badla hai.\n\n- CreditSetu",
        ),
    },
    "mr": {
        "register": (
            "तुमचा CreditSetu नोंदणी कोड",
            "नमस्कार,\n\nCreditSetu वर खाते तयार करण्यासाठी तुमचा कोड आहे:\n\n    {code}\n\n"
            "हा कोड {minutes} मिनिटांत कालबाह्य होईल. तो कोणालाही सांगू नका; CreditSetu चे "
            "कर्मचारी तो कधीही विचारणार नाहीत.\n\nहे तुम्ही केले नसेल तर या ईमेलकडे दुर्लक्ष करा. "
            "कोडशिवाय कोणतेही खाते तयार होत नाही.\n\n- CreditSetu",
        ),
        "reset": (
            "तुमचा CreditSetu पासवर्ड रीसेट कोड",
            "नमस्कार,\n\nतुमचा CreditSetu पासवर्ड बदलण्यासाठी तुमचा कोड आहे:\n\n    {code}\n\n"
            "हा कोड {minutes} मिनिटांत कालबाह्य होईल. तो कोणालाही सांगू नका.\n\nहे तुम्ही केले "
            "नसेल तर या ईमेलकडे दुर्लक्ष करा. तुमचा पासवर्ड बदलणार नाही.\n\n- CreditSetu",
        ),
        "exists": (
            "तुमचे CreditSetu खाते",
            "नमस्कार,\n\nकोणीतरी (कदाचित तुम्ही) या ईमेल पत्त्याने CreditSetu खाते तयार करण्याचा "
            "प्रयत्न केला. या पत्त्यावर आधीच एक खाते आहे: साइन इन करा, किंवा नवीन पासवर्ड "
            "ठेवण्यासाठी साइन-इन पानावर \"पासवर्ड विसरलात?\" निवडा.\n\nहे तुम्ही केले नसेल तर या "
            "ईमेलकडे दुर्लक्ष करा. काहीही बदललेले नाही.\n\n- CreditSetu",
        ),
    },
    "ta": {
        "register": (
            "உங்கள் CreditSetu பதிவுக் குறியீடு",
            "வணக்கம்,\n\nCreditSetu கணக்கை உருவாக்க உங்கள் குறியீடு:\n\n    {code}\n\n"
            "இந்தக் குறியீடு {minutes} நிமிடங்களில் காலாவதியாகும். இதை யாரிடமும் பகிர "
            "வேண்டாம்; CreditSetu ஊழியர்கள் இதை ஒருபோதும் கேட்க மாட்டார்கள்.\n\nஇதை நீங்கள் "
            "கோரவில்லை என்றால், இந்த மின்னஞ்சலைப் புறக்கணிக்கவும். குறியீடு இல்லாமல் எந்தக் "
            "கணக்கும் உருவாகாது.\n\n- CreditSetu",
        ),
        "reset": (
            "உங்கள் CreditSetu கடவுச்சொல் மீட்டமைப்புக் குறியீடு",
            "வணக்கம்,\n\nஉங்கள் CreditSetu கடவுச்சொல்லை மாற்ற உங்கள் குறியீடு:\n\n    {code}\n\n"
            "இந்தக் குறியீடு {minutes} நிமிடங்களில் காலாவதியாகும். இதை யாரிடமும் பகிர "
            "வேண்டாம்.\n\nஇதை நீங்கள் கோரவில்லை என்றால், இந்த மின்னஞ்சலைப் புறக்கணிக்கவும். "
            "உங்கள் கடவுச்சொல் மாறாது.\n\n- CreditSetu",
        ),
        "exists": (
            "உங்கள் CreditSetu கணக்கு",
            "வணக்கம்,\n\nயாரோ (ஒருவேளை நீங்கள்) இந்த மின்னஞ்சல் முகவரியுடன் CreditSetu கணக்கை "
            "உருவாக்க முயன்றனர். இந்த முகவரிக்கு ஏற்கனவே ஒரு கணக்கு உள்ளது: உள்நுழையவும், அல்லது "
            "புதிய கடவுச்சொல்லை அமைக்க உள்நுழைவுப் பக்கத்தில் \"கடவுச்சொல் மறந்துவிட்டதா?\" "
            "என்பதைத் தேர்ந்தெடுக்கவும்.\n\nஇதை நீங்கள் செய்யவில்லை என்றால், இந்த "
            "மின்னஞ்சலைப் புறக்கணிக்கவும். எதுவும் மாறவில்லை.\n\n- CreditSetu",
        ),
    },
    "te": {
        "register": (
            "మీ CreditSetu నమోదు కోడ్",
            "నమస్కారం,\n\nCreditSetu ఖాతాను సృష్టించడానికి మీ కోడ్:\n\n    {code}\n\n"
            "ఈ కోడ్ గడువు {minutes} నిమిషాల్లో ముగుస్తుంది. దీన్ని ఎవరితోనూ పంచుకోకండి; "
            "CreditSetu సిబ్బంది దీన్ని ఎప్పుడూ అడగరు.\n\nఇది మీరు చేయకపోతే, ఈ ఇమెయిల్‌ను "
            "పట్టించుకోకండి. కోడ్ లేకుండా ఏ ఖాతా సృష్టించబడదు.\n\n- CreditSetu",
        ),
        "reset": (
            "మీ CreditSetu పాస్‌వర్డ్ రీసెట్ కోడ్",
            "నమస్కారం,\n\nమీ CreditSetu పాస్‌వర్డ్‌ను మార్చడానికి మీ కోడ్:\n\n    {code}\n\n"
            "ఈ కోడ్ గడువు {minutes} నిమిషాల్లో ముగుస్తుంది. దీన్ని ఎవరితోనూ పంచుకోకండి.\n\n"
            "ఇది మీరు చేయకపోతే, ఈ ఇమెయిల్‌ను పట్టించుకోకండి. మీ పాస్‌వర్డ్ మారదు.\n\n- CreditSetu",
        ),
        "exists": (
            "మీ CreditSetu ఖాతా",
            "నమస్కారం,\n\nఎవరో (బహుశా మీరే) ఈ ఇమెయిల్ చిరునామాతో CreditSetu ఖాతాను సృష్టించడానికి "
            "ప్రయత్నించారు. ఈ చిరునామాకు ఇప్పటికే ఒక ఖాతా ఉంది: సైన్ ఇన్ చేయండి, లేదా కొత్త "
            "పాస్‌వర్డ్ పెట్టుకోవడానికి సైన్-ఇన్ పేజీలో \"పాస్‌వర్డ్ మర్చిపోయారా?\" ఎంచుకోండి."
            "\n\nఇది మీరు చేయకపోతే, ఈ ఇమెయిల్‌ను పట్టించుకోకండి. ఏదీ మారలేదు.\n\n- CreditSetu",
        ),
    },
    "kn": {
        "register": (
            "ನಿಮ್ಮ CreditSetu ನೋಂದಣಿ ಕೋಡ್",
            "ನಮಸ್ಕಾರ,\n\nCreditSetu ಖಾತೆ ರಚಿಸಲು ನಿಮ್ಮ ಕೋಡ್:\n\n    {code}\n\n"
            "ಈ ಕೋಡ್‌ನ ಅವಧಿ {minutes} ನಿಮಿಷಗಳಲ್ಲಿ ಮುಗಿಯುತ್ತದೆ. ಇದನ್ನು ಯಾರೊಂದಿಗೂ "
            "ಹಂಚಿಕೊಳ್ಳಬೇಡಿ; CreditSetu ಸಿಬ್ಬಂದಿ ಇದನ್ನು ಎಂದಿಗೂ ಕೇಳುವುದಿಲ್ಲ.\n\nಇದನ್ನು ನೀವು "
            "ಮಾಡದಿದ್ದರೆ, ಈ ಇಮೇಲ್ ಅನ್ನು ನಿರ್ಲಕ್ಷಿಸಿ. ಕೋಡ್ ಇಲ್ಲದೆ ಯಾವುದೇ ಖಾತೆ ರಚನೆಯಾಗುವುದಿಲ್ಲ."
            "\n\n- CreditSetu",
        ),
        "reset": (
            "ನಿಮ್ಮ CreditSetu ಪಾಸ್‌ವರ್ಡ್ ಮರುಹೊಂದಿಸುವ ಕೋಡ್",
            "ನಮಸ್ಕಾರ,\n\nನಿಮ್ಮ CreditSetu ಪಾಸ್‌ವರ್ಡ್ ಬದಲಾಯಿಸಲು ನಿಮ್ಮ ಕೋಡ್:\n\n    {code}\n\n"
            "ಈ ಕೋಡ್‌ನ ಅವಧಿ {minutes} ನಿಮಿಷಗಳಲ್ಲಿ ಮುಗಿಯುತ್ತದೆ. ಇದನ್ನು ಯಾರೊಂದಿಗೂ "
            "ಹಂಚಿಕೊಳ್ಳಬೇಡಿ.\n\nಇದನ್ನು ನೀವು ಮಾಡದಿದ್ದರೆ, ಈ ಇಮೇಲ್ ಅನ್ನು ನಿರ್ಲಕ್ಷಿಸಿ. ನಿಮ್ಮ "
            "ಪಾಸ್‌ವರ್ಡ್ ಬದಲಾಗುವುದಿಲ್ಲ.\n\n- CreditSetu",
        ),
        "exists": (
            "ನಿಮ್ಮ CreditSetu ಖಾತೆ",
            "ನಮಸ್ಕಾರ,\n\nಯಾರೋ (ಬಹುಶಃ ನೀವೇ) ಈ ಇಮೇಲ್ ವಿಳಾಸದಿಂದ CreditSetu ಖಾತೆ ರಚಿಸಲು "
            "ಪ್ರಯತ್ನಿಸಿದರು. ಈ ವಿಳಾಸಕ್ಕೆ ಈಗಾಗಲೇ ಒಂದು ಖಾತೆ ಇದೆ: ಸೈನ್ ಇನ್ ಮಾಡಿ, ಅಥವಾ ಹೊಸ "
            "ಪಾಸ್‌ವರ್ಡ್ ಹೊಂದಿಸಲು ಸೈನ್-ಇನ್ ಪುಟದಲ್ಲಿ \"ಪಾಸ್‌ವರ್ಡ್ ಮರೆತಿರಾ?\" ಆಯ್ಕೆಮಾಡಿ.\n\n"
            "ಇದನ್ನು ನೀವು ಮಾಡದಿದ್ದರೆ, ಈ ಇಮೇಲ್ ಅನ್ನು ನಿರ್ಲಕ್ಷಿಸಿ. ಏನೂ ಬದಲಾಗಿಲ್ಲ.\n\n- CreditSetu",
        ),
    },
}

LOCALES = tuple(TEMPLATES)


def locale_for(language: str | None) -> str:
    code = (language or "").strip().lower()
    return code if code in TEMPLATES else "en"


def render(kind: str, language: str | None, *, code: str = "", minutes: int = 5) -> tuple[str, str]:
    """(subject, plain-text body) for `kind` in the requested locale (English if unknown)."""
    if kind not in KINDS:
        raise ValueError(f"unknown email kind {kind!r}")
    subject, body = TEMPLATES[locale_for(language)][kind]
    return subject, body.format(code=code, minutes=minutes)
