# Zásady ochrany osobních údajů

**Petali, Petali Lite, Petali ID a web Petali**
Poslední aktualizace: 12. prosince 2026

## 1. Kdo odpovídá za vaše údaje

Správcem osobních údajů popsaných v těchto zásadách je **Milan Fridrich** (dále „provozovatel“).

Kontakt pro vše kolem ochrany soukromí, včetně uplatnění vašich práv: **support@alex.lives-in-the.cloud** (oficiální adresa podpory Petali).

## 2. Stručně

- Petali měří, jak počítač používáte (Aktivní práce, použité programy, hardwarové senzory). **Ve výchozím stavu to všechno zůstává na vašem počítači.**
- Pokud si vytvoříte Petali ID a přihlásíte se, může Petali uložit kopii vybraných údajů do Petali Cloudu, aby je ukázaly vaše počítače a webová aplikace Petali ID.
- Petali nikdy nečte názvy oken, obsah oken, snímky obrazovky, stisky kláves ani soubory. U programů čte jen název souboru programu, který je v popředí.
- Žádná reklama, žádné sledovací pixely, žádný prodej údajů. Software neobsahuje žádnou analytickou ani reklamní službu.
- Petali Newsletter je dobrovolný a **vypnutý, dokud si ho sami nezvolíte** (políčko není nikdy předzaškrtnuté). Kdykoli ho můžete vypnout.
- Petali kontroluje GitHub kvůli novým verzím (lze vypnout) a pomocník Alex může používat AI službu jen pro dospělé účty a jen v režimu AI; viz oddíly 18 a 19.
- Petali ID můžete kdykoli smazat sami. Smazáním se účet i jeho cloudová data trvale odstraní.

## 3. Údaje, které zůstávají na vašem počítači

Petali (desktopová aplikace, plná edice i Petali Lite) funguje bez účtu. Bez Petali ID ukládá následující **pouze na vašem počítači**, ve složce aplikačních dat aplikace:

- **Aktivní práce**: jak dlouho jste počítač každý den aktivně používali, podle toho, zda je obrazovka odemčená a počítač v provozu (stav zámku a nečinnosti ve Windows). Z časů zamknutí a odemknutí se počítají relace.
- **Použité programy**: název souboru programu v popředí (například `chrome.exe`) a čas v něm strávený. Petali nečte názvy oken, obsah, snímky obrazovky, stisky kláves ani soubory, které otevíráte.
- **Sledování hardwaru**: zatížení procesoru a grafiky, paměť, disk, baterie a přenos po síti; v plné edici také teploty, otáčky ventilátorů a příkon, které čte pomocný program (`PetaliSensorHelper.exe`, postavený na LibreHardwareMonitor) spouštěný plánovanou úlohou Windows s právy správce. Petali Lite tento pomocný program neobsahuje.
- **Události Zdraví zařízení** a historie odvozená z těchto měření, vaše rostlina a její růst a vaše nastavení.

Tato data smažete odstraněním složky s daty aplikace nebo odinstalací Petali.

## 4. Petali ID: váš účet

Když si vytvoříte Petali ID (v desktopové aplikaci nebo ve webové aplikaci Petali ID), Petali Cloud ukládá:

- vaši **e-mailovou adresu** a, pokud jste ho zadali, **zobrazované jméno**;
- **heslo**, a to pouze jako solený otisk (hash, Argon2id), nikdy v čitelné podobě; účty vytvořené přes Google heslo nemají;
- **Petali ID** (trvalý identifikátor ve tvaru `PTL-XXXX-XXXX-XXXX`);
- vaše **datum narození**, které zadáte při vytvoření účtu (účet vytvořený bez něj, například před zavedením této funkce nebo přes Google, se na ně zeptá později; zadat jde jen jednou). Slouží jen k určení, zda jde o **dětský účet**, který potřebuje souhlas rodiče nebo zákonného zástupce. Aplikace ani rozhraní služby ho nikdy nezobrazují ani nevracejí a nezapisuje se do logů; ukazují jen výsledek (dítě, teenager, dospělý). V databázi je uloženo jako prosté datum a smaže se spolu s účtem;
- data vytvoření a poslední změny účtu, zda je e-mail potvrzen, a předvolby účtu (jazyk, zda chcete bezpečnostní upozornění);
- pokud se přihlašujete přes Google: identifikátor vašeho účtu u Googlu a e-mail, který nám Google při propojení sdělil. Vaše heslo ke Googlu nedostáváme.

## 5. Přihlášení (relace) a bezpečnostní záznamy

Při každém přihlášení Petali Cloud uloží **relaci**: otisk přihlašovacího tokenu (nikdy samotný token), označení, kterým se aplikace představila (například „Petali on Windows“), vaši **IP adresu** a **identifikaci prohlížeče či aplikace (user agent)** a kdy byla relace vytvořena, naposledy použita a kdy vyprší. Relace můžete ukončit v Petali ID. Ve výchozím nastavení relace nepřežije déle než 180 dní, ať ji používáte jakkoli často.

Uchováváme také **bezpečnostní události** (například přihlášení, změna hesla, ukončení relace) s IP adresou a user agentem a krátkodobá počítadla, která zpomalují opakované zadávání špatného hesla (uložená pod hashovaným klíčem). IP adresa se využívá i k omezení četnosti požadavků.

## 6. Počítače (správa zařízení)

Když se na počítači přihlásíte, zaregistruje se k vašemu účtu. Petali Cloud ukládá jeho **název** (výchozí je název počítače, který můžete přejmenovat), platformu, verzi Petali, **popis hardwaru** (například model procesoru, počet vláken, paměť, verzi systému, architekturu), stav a kdy byl přidán a naposledy synchronizován. Počítače můžete v Petali ID přejmenovat nebo odebrat.

## 7. Cloudová synchronizace

Dokud jste přihlášeni, Petali synchronizuje mezi vašimi počítači a Petali Cloudem tyto druhy údajů. Samostatný vypínač neexistuje: synchronizace začne přihlášením a skončí odhlášením.

- **Nastavení**: jazyk, volba a jméno rostliny, efekty, režim den/noc, rozložení panelu, nastavení upozornění a kategorie, které programům přiřadíte.
- **Denní využití a Aktivní práce** každého počítače.
- **Programy použité za den** (názvy souborů programů a čas, i po hodinách).
- **Souhrny hardwaru** (denní a hodinové souhrny zatížení, teploty a podobných hodnot) a **události Zdraví zařízení**.
- **Růst rostliny** a, používáte-li Petali Family, **výsledek pravidel digitální pohody** (například zda byl dosažen denní limit).

Platí stejné meze jako na počítači: žádné názvy oken, obsah, snímky obrazovky ani stisky kláves. Synchronizovaná data jsou svázána s vaším účtem a počítačem, ze kterého pocházejí.

## 8. Petali Family (nepovinné)

Pokud rodinu vytvoříte nebo do ní vstoupíte, Petali Cloud navíc ukládá: rodinu a její členy s rolemi (například rodič nebo dítě), oprávnění a volby soukromí každého člena, pozvánky (odeslané přes Petali ID nebo e-mailovou adresu; otevřené pozvánky ve výchozím nastavení vyprší za 7 dní), počítače sdílené s rodinou, **pravidla digitální pohody** (denní limity, rozvrhy, přestávky) a jejich denní výsledky a **auditní záznam** rodinných akcí (včetně IP adresy toho, kdo akci provedl). Členové vidí jen to, co povolují oprávnění a volby soukromí rodiny. Člen si nastavuje pravidla sám sobě; rodič s příslušným oprávněním může nastavit pravidla dítěti (členu v roli dítěte, jehož účet není dospělý). Pravidlo rodiče platí hned: dítě ho vidí a je o něm upozorněno, ale nemůže ho odmítnout, změnit ani vypnout; může to jen rodič. Pravidla rodiči ani dospělému účtu nikdo nastavit nemůže.

Petali Family má nastavovat rodič nebo zákonný zástupce. Rodič může denní limit, rozvrh nebo pravidlo večerky označit jako **vynucené**; dítě ho nemusí přijmout. Využití měří přímo dětský počítač s Windows (z existujícího sledování aktivní práce a aplikací v Petali), pravidlo vyhodnocuje z kopie pravidel uložené na tomto počítači (funguje i bez internetu) a když je limit dosažen nebo začne omezený čas, zobrazí oznámení a **zamkne relaci Windows**. Petali nic nezavírá ani nemaže. Stav vynucení za den (kolikrát byl počítač zamčen, které omezení už mělo upozornění) je uložen v malém souboru na tomto počítači, chráněném klíčovým kontrolním součtem proti náhodným nebo běžným úpravám; nenahrává se. Pravidlo, které není označené jako vynucené, jen připomíná.

Souhlas rodiče u dětského účtu: viz část 17.

## 9. Web, webová aplikace Petali ID a cookies

- Web a webová aplikace Petali ID jsou hostovány u **Netlify**, který zpracovává technické údaje o požadavku (například IP adresu a požadovanou adresu), aby stránky doručil. Požadavky webové aplikace na Petali Cloud procházejí přes web na backend hostovaný u **Render**.
- Webová aplikace Petali ID používá **vlastní (first-party) relační cookie** (HttpOnly, SameSite=Strict), která vás udržuje přihlášené, a místní úložiště prohlížeče, IndexedDB a service worker pro volbu motivu, krátkodobou offline kopii vašich údajů a instalovatelnou aplikaci. To je pro fungování aplikace nezbytné; žádné reklamní ani analytické cookies nepoužíváme. Při odhlášení nebo smazání účtu se v daném prohlížeči vymažou.
- Stránky webu i webová aplikace Petali ID **mají všechna písma přímo na svém serveru** (Fraunces, Work Sans, JetBrains Mono, Manrope, DM Mono); nekontaktuje se žádná služba s písmy a žádná stránka nenačítá cizí skript, obrázek ani sledovací prvek. Nepoužíváme analytiku ani reklamu.
- **Přihlášení přes Google** (tam, kde je nabízeno) vás přesměruje na přihlašovací stránku Googlu; platí tam zásady ochrany soukromí Googlu. Během přihlášení drží stav tohoto přihlášení krátkodobá podepsaná cookie naší domény (HttpOnly, SameSite=Lax), která se poté zahodí.
- Nepovinná stránka **Support Petali** nevyžaduje účet, cookies ani backend: SEPA platební QR kód se vykreslí ve vašem prohlížeči jen z vámi zvolené částky a veřejných údajů příjemce, tedy provozovatele. Stránka sama o vás nic neshromažďuje a nevidí, zda platíte. Platba je běžný bankovní převod, který zpracovává vaše banka a banka provozovatele podle svých podmínek, a výpis z účtu provozovatele ukazuje to, co každý bankovní převod.
- **Formulář zpětné vazby** (web, otevřený také z aplikace pro Windows nebo z Petali ID) odesílá, co napíšete (zprávu, druh a e-mailovou adresu jen tehdy, když ji uvedete), do Petali Cloud, který ji e-mailem přes **Resend** doručí do soukromé schránky provozovatele. Nevyžaduje účet. Zpráva se neukládá do databáze; existuje ve schránce provozovatele a v záznamech o doručení u poskytovatele e-mailu. Adresu, kterou uvedete, provozovatel používá jen k odpovědi vám. Ochrana před zneužitím používá krátkodobé omezení počtu požadavků podle vaší IP adresy.
- **E-mail na adresu podpory** (support@alex.lives-in-the.cloud): zpráva, kterou tam pošlete, se přijme přes **Resend**, uloží se do databáze Petali Cloud (adresa a jméno odesílatele, předmět, text zprávy, technické hlavičky e-mailu a v rámci omezení velikosti a typu souborů i přílohy) a provozovatel o ní dostane upozornění e-mailem. Používá se jen k odpovědi vám a k vyřízení vašeho požadavku. Zprávy se automaticky nemažou; napište na adresu podpory a zprávy, které jste poslali, smažeme. Neposílejte e-mailem hesla ani jiné citlivé údaje.

## 10. E-mail

Petali Cloud odesílá e-maily jen tehdy, když provozovatel nastavil poskytovatele e-mailu (software podporuje **Resend**); aplikace vám sdělí, že e-mail není k dispozici. Jde o zprávu k potvrzení adresy, o zprávu s pozvánkou, když vás někdo pozve do Petali Family na e-mailovou adresu (obsahuje jméno zvoucího, název rodiny, nabízenou roli a kód pozvánky), a o oznámení po smazání účtu. Neposíláme reklamu ani newslettery. Vaše předvolba „bezpečnostní upozornění“ je uložena v účtu; software zatím neodesílá samostatné e-maily s upozorněními.

**Petali Newsletter.** Newsletter obsahuje tipy, novinky o nových funkcích a důležité aktualizace a posílá se zřídka (nejvýše přibližně jednou měsíčně). Je dobrovolný: políčko můžete zaškrtnout při vytvoření Petali ID (nikdy se nezaškrtává za vás) nebo ho zapnout později v nastavení Petali ID a tamtéž ho kdykoli vypnout. Posílá se jen na ověřené adresy. Každý newsletter obsahuje odhlašovací odkaz, který funguje bez přihlášení, a hlavičky zprávy podporují odhlášení jedním kliknutím v poštovních programech; odhlášení platí okamžitě a poté vám už žádná zpráva nepřijde. Právním základem je váš souhlas (čl. 6 odst. 1 písm. a) GDPR a § 7 zákona č. 480/2004 Sb. pro obchodní sdělení); souhlas můžete kdykoli odvolat, což nemá vliv na vše, co proběhlo dříve. Abychom mohli vaše rozhodnutí doložit, u každé změny zaznamenáváme, zda jste se přihlásili, nebo odhlásili, kdy, odkud (registrace, nastavení, odkaz v e-mailu nebo odhlášení jedním kliknutím) a která verze znění byla zobrazena. Záznam uchováváme po dobu, po kterou může být potřeba k doložení udělení nebo odvolání souhlasu. Po smazání účtu se odběr smaže a záznam neobsahuje e-mailovou adresu ani vazbu na vás, jen klíčovaný otisk adresy. Newslettery se odesílají přes výše uvedeného poskytovatele e-mailu.

## 11. Proč údaje používáme (účely a právní tituly)

| Co | Proč | Právní titul (GDPR) |
|---|---|---|
| Účet, přihlášení, relace, počítače, cloudová synchronizace, Family | Poskytnutí Petali ID a funkcí, které požadujete | čl. 6 odst. 1 písm. b) plnění smlouvy |
| Bezpečnostní události, IP adresa, omezování četnosti, prevence zneužití, provozní logy | Ochrana účtů a služby | čl. 6 odst. 1 písm. f) oprávněný zájem |
| Zpětná vazba a zprávy podpoře | Odpověď vám a zlepšování Petali | čl. 6 odst. 1 písm. f) oprávněný zájem |
| Záznam o smazání účtu (pouze hash) | Odpovědi na dotazy ke smazání | čl. 6 odst. 1 písm. f) oprávněný zájem |
| Rodinná pravidla dětí | Nastavují rodiče nebo zákonní zástupci v rámci rodiny | čl. 6 odst. 1 písm. b) a f); souhlas nositele rodičovské odpovědnosti, pokud je třeba |

## 12. Kdo údaje přijímá

Poskytovatelé, kteří údaje zpracovávají pro provozovatele (zpracovatelé): **Render** (hosting backendu), **Neon** (databáze PostgreSQL), **Netlify** (hosting webu a webové aplikace Petali ID), **Resend** (e-mail včetně doručení zpráv ze zpětné vazby, je-li zapnut), **Cloudflare** (AI služba Alexe, jen pokud ji provozovatel zapnul a jen v režimu AI, viz oddíl 18), **GitHub** (instalační soubory a informace o aktualizacích, viz oddíl 19). **Google** je samostatným příjemcem jen u přihlášení přes Google. Osobní údaje neprodáváme a neposkytujeme je pro reklamu.

Někteří z těchto poskytovatelů sídlí ve Spojených státech nebo tam mohou údaje zpracovávat. Při předání osobních údajů mimo Evropský hospodářský prostor se musí předání opírat o základ, který připouští kapitola V GDPR (například rozhodnutí o odpovídající ochraně nebo standardní smluvní doložky). Záruky, o které se který poskytovatel opírá, popisuje jeho vlastní dokumentace.

## 13. Jak dlouho údaje uchováváme

| Údaje | Doba |
|---|---|
| Účet, počítače, synchronizovaná data, nastavení, rodinná data | Do smazání účtu (nebo odebrání počítače či rodiny) |
| Relace | Do ukončení; ukončené nebo vypršelé relace se mažou po 30 dnech |
| Bezpečnostní události | 90 dní |
| Počítadla špatných hesel | Mažou se zhruba po 1 dni |
| Auditní záznam rodiny | 400 dní |
| Vyřízené pozvánky a převody zařízení | 90 dní |
| Anonymní záznam o smazání (hash Petali ID, datum, bez e-mailu) | 12 měsíců |
| Zprávy zpětné vazby | Petali Cloud je neukládá: formulář je doručí e-mailem do schránky provozovatele. Pevná lhůta pro smazání není stanovena |
| Provozní logy poskytovatelů | Uchovávají hostingoví poskytovatelé podle vlastního nastavení; kód Petali tyto lhůty nenastavuje |
| Zálohy databáze | Kód Petali Cloud žádné zálohy nevytváří ani nemaže. Případnou zálohu provozovatele databáze řídí jeho vlastní podmínky a nastavení |

## 14. Zabezpečení

Hesla jsou hashována algoritmem Argon2id. Přihlašovací tokeny se ukládají pouze jako otisky a průběžně se obměňují; použití starého tokenu znovu relaci ukončí. Spojení je šifrováno (HTTPS). Přístup k údajům má jen vlastník účtu (a v rodině jen v rozsahu oprávnění); omezení četnosti požadavků chrání přihlášení a citlivé akce. Žádný systém není dokonale bezpečný; pokud by porušení zabezpečení ohrozilo vaše práva, informujeme vás i úřad, jak vyžaduje zákon.

## 15. Vaše práva

Podle GDPR máte právo na přístup ke svým údajům, na jejich opravu, výmaz nebo omezení zpracování, na jejich přenositelnost, na vznesení námitky proti zpracování založenému na oprávněném zájmu a na odvolání uděleného souhlasu. V Petali ID můžete své údaje a počítače zobrazit a měnit, ukončit relace a účet sami smazat. V ostatních případech, včetně kopie vašich údajů (samoobslužný export zatím neexistuje), napište na výše uvedený kontakt; odpovíme do jednoho měsíce.

Stížnost můžete podat u českého dozorového úřadu, **Úřadu pro ochranu osobních údajů** (www.uoou.cz), nebo u úřadu ve své zemi.

## 16. Smazání účtu

V Petali ID (desktop: Účet, „Smazat účet navždy“; web: Nastavení, „Delete account“) potvrdíte svým Petali ID a heslem. Smazání je okamžité a nelze ho vzít zpět:

- **Smaže se**: účet, váš e-mail a jméno, relace a bezpečnostní události, všechny registrované počítače, všechna synchronizovaná data, nastavení a propojení s Googlem, vaše členství v rodině. Jste-li jediným členem rodiny, rodina zanikne s účtem. Pokud vlastníte rodinu s dalšími členy, musíte nejprve předat vlastnictví nebo rodinu zrušit.
- **Upraví se**: záznamy, které patří jiným lidem a zmiňují vás (například položky rodinné historie), ztratí vazbu na vás a odstraní se z nich vaše IP adresa.
- **Zůstane**: anonymní záznam o smazání (hash Petali ID a datum) po dobu 12 měsíců; kopie v lozích poskytovatelů a v případných zálohách provozovatele databáze vypršejí podle jejich vlastního nastavení. Petali Cloud nemá žádnou platební, fakturační ani licenční funkci, proto se žádné údaje vašeho účtu neuchovávají pro účetní účely.
- **Nedotčeno**: data uložená jen na vašich počítačích, která ovládáte vy.
- Po smazání zašleme oznámení na váš e-mail a adresu neuchováváme.

## 17. Děti

Petali se při vytvoření Petali ID ptá na datum narození a podle něj účty třídí. V České republice je věk digitálního souhlasu 15 let; tato hranice je nastavením služby.

- **Mladší než tento věk (dětský účet):** účet existuje, ale synchronizace, správa počítačů a Petali Family zůstávají zamčené, dokud rodič nebo zákonný zástupce nedá souhlas. Relace dítěte ukáže jednorázový kód (ve výchozím nastavení platí 7 dní). Rodič se přihlásí do **vlastního** Petali ID a kód zadá. Schválit může jen účet, jehož datum narození ukazuje dospělou osobu a jehož e-mail je potvrzen. Žádost bez odpovědi je *neověřená žádost* a nic neodemyká; jako souhlas rodiče se eviduje až schválení. Rodič může odmítnout, nebo později souhlas odvolat, a cloudové funkce dítěte se okamžitě znovu zamknou (nic se nemaže). Pokud schvalující rodič smaže svůj účet, jeho souhlas se odvolá. Petali nemůže ověřit, že schvalující je skutečně rodič nebo zákonný zástupce dítěte: to potvrzuje rodič.
- **Od tohoto věku do 17 let (teenager):** běžný účet bez schvalování; nemůže založit rodinu ani být v ní rodičem.
- **Dospělí:** běžný účet; může schvalovat děti a spravovat rodinu.
- **Starší účty bez data narození** fungují dál jako dříve, dokud ho nezadají.

Co se k tomu ukládá: datum narození (část 4) a u každé žádosti o souhlas dětský a schvalující účet, stav, časy a kontrolní součet jednorázového kódu (ne kód samotný). Tyto záznamy se smažou spolu s kterýmkoli z účtů. Pokud se domníváte, že dítě vytvořilo účet bez svolení, napište nám a účet smažeme.

## 18. Alex, pomocník Petali

Alex odpovídá na otázky o Petali a po vašem potvrzení může změnit některá nastavení Petali. Alex má dva režimy. **Režim Core** běží celý ve vašem počítači a nic nikam neposílá. **Režim AI** je dostupný jen přihlášeným dospělým účtům a jen když ho provozovatel zapnul. V režimu AI se vaše zpráva posílá přes Petali Cloud službě **Cloudflare Workers AI** spolu s posledními nejvýše 14 zprávami konverzace (každá zkrácená na 1 800 znaků), verzí aplikace, edicí, jazykem a motivem, několika nápovědnými záznamy k dotazu a výsledky nástrojů, které Alex použil (například hodnoty hardwaru; seznam programů jen pokud jste to povolili). Jméno, e-mailová adresa, identifikátor účtu, název počítače ani data rodiny se neposílají. Dětské účty používají jen režim Core. Petali Cloud ukládá vaše konverzace, abyste viděli historii; konverzaci můžete kdykoli smazat a všechny se smažou spolu s účtem. Logy obsahují jen kódy a počty. Každý účet má nejvýše 25 odpovědí AI denně; poté Alex pokračuje v režimu Core. Alex nikdy nic nezmění bez vašeho potvrzení v okně aplikace. Pokud o to požádáte a potvrdíte to, může vám Alex konverzaci poslat e-mailem; odešle se jen na vaši vlastní ověřenou adresu. Právním základem je poskytnutí funkce, kterou si vyžádáte (čl. 6 odst. 1 písm. b) GDPR). Cloudflare může zpracovávat data ve Spojených státech; viz oddíl 12.

## 19. Kontrola aktualizací

Petali kontroluje na **GitHub Releases**, zda existuje novější verze, při spuštění a čas od času; v nastavení to lze vypnout (ručně lze kontrolovat dál). GitHub obdrží obvyklé údaje webového požadavku, například vaši IP adresu, a z požadavku je vidět verze a edice Petali. Žádná data účtu se neposílají. Když se rozhodnete aktualizovat, instalační soubor se stáhne z GitHubu a před instalací se ověří jeho kontrolní součet. Data Petali ve vašem počítači se při aktualizaci zachovají.

## 20. Změny

Zásady upravíme, když se změní software nebo zpracování údajů, a uvedeme datum nahoře. O významných změnách budeme přihlášené uživatele informovat v aplikaci nebo e-mailem.

## 21. Kontakt

**Milan Fridrich**, support@alex.lives-in-the.cloud (oficiální adresa podpory Petali).

