/**
 * 1024 short German nouns (3-5 letters, a-z only: no umlauts, no ß) for
 * pairing PINs. 1024 = 2^10, so every randomly chosen word carries exactly
 * 10 bits. Hand-picked for being common, easy to type and neutral.
 *
 * Do not change existing entries: the list only affects newly generated PINs,
 * but tests check its size and format.
 */
export const PIN_WORDS: readonly string[] = `
	aal abend abo achse acker adel ader adler affe agent ahorn akku akt akte alarm album
	alge alm alpe alpen altar amsel amt anis anker anzug apfel april arena arm armee aroma
	art arzt asche ast atem atlas atom auge auto axt bach bad bahn ball band banjo
	bank bar bart basis bass bau bauch bauer baum beere beet beil bein berg besen beton
	bett beule beute bibel biber biene bier bild birke birne bison blase blatt blei blick blitz
	block bluff blume bluse blut boa bock boden bogen bohne boje bon bonus boot bord borke
	boss bote box boxer brand brei brett brief brise brot bruch brust brut bube buch buche
	bucht bude bug bund burg bus busch cafe chip chor clown code comic creme dach dachs
	dame damm dampf datum dauer deck decke degen deich deko delle delta depot ding dino disco
	diva docht dock dohle dom donut dorf dorn dose dosis draht drama drang dreck duft duo
	dur dutt ebbe ebene eber echo ecke efeu ehe eiche eimer eis eisen elan elch elfe
	emu engel ente epos erbe erbse erde erker esche esel essig etage etui eule euro fabel
	faden fahne falke fall falte fan farbe farm farn faser fass fauna faust feder fee feier
	feige feile feld felge fell fels ferse fest fett feuer fibel figur filet film filz fink
	finte firma fisch flair fleck floh flora flur fluss flut folie form fort foto foyer frack
	frage frau frist front frost fuchs fuge funke gabe gabel gala galle gans garn gas gast
	gatte gecko geier geige geist gelee genie geste gilde gips glanz glas glut gnom gold golf
	gong grab grad gras grat grill grube gummi gunst gurke gurt guss haar hafen hafer hahn
	hai haken halde hall halle halm hals hand hanf hang harfe harke harz hase hast haube
	hauch haus haut haxe hebel hecht hecke hefe heft heide heim held helm hemd henne herd
	herde herz heu hexe hirn hirse hirt hit hitze hobby hobel hocke hof honig horde horn
	hose hotel huf huhn humor hund hupe hut hymne idee igel iglu ikone imker index insel
	iris jacht jacke jade jagd jahr jazz jeans joch jodel joker jubel juli junge juni jury
	kabel kahn kai kajak kakao kalb kalk kamel kamin kamm kampf kanal kanne kante kanu kappe
	karo karre karte kasse kater kauf kauz kebab kefir kegel keil keim keks kelch kelle kern
	kerze kette keule kiel kies kilo kind kinn kino kiosk kippe kiste kitt kiwi klang klaue
	klee kleid klotz kluft knabe knall knick knie knopf koala kobra koch kohl kohle koje kombi
	komet konto kopf korb korn kost krach kraft krake kram kran krebs kreis kreuz krimi krone
	krug kugel kuh kuli kunde kunst kur kurs kurve kuss kutte labor lachs lack lade lage
	laib lama lamm lampe land lanze larve lasso last latte laub lauch lauf laune laus lava
	leder lego lehm lehre leib leier leim leine lende licht lid lied liege lift liga lilie
	limo linde linie linse lippe liste lob loch locke loge lohn los lot lotse lotto luchs
	luft luke lunge lupe lust macht magen magie mahl mais makel maler malz mama mamba mango
	manko mappe marke markt mars maske mast matte mauer maul maus meer mehl meise memo menge
	mensa messe meter miene miete mieze mikro milch mimik mine mini minze mixer mode mofa mohn
	mokka molch mole monat mond moor moos moped mops most motiv motor motte muff mulde mund
	muse musik mut nabel nacho nacht nadel nagel napf narbe narr nase natur nebel neffe nelke
	neon nerv nest netz niete nixe nonne note nudel nugat null nuss oase oboe obst ochse
	ofen ohr olive oma omen onkel opa opal oper orca orden orgel orkan ort osten otter
	ozean paar pacht paket pakt palme panda panne papa pappe papst park parka party pass pasta
	pate pause pech pedal pegel pelle pelz perle pesto pfad pfahl pfand pfau pfeil pferd pflug
	pfote pfund piano pille pilot pilz pinie pirat piste pixel pizza plan plane platz pluto pokal
	polka polo pomp pony pore porto post pott preis prinz prise probe prosa pudel puder puls
	pult pumpe punkt puppe pute quark quarz quiz quote rabe rad radar radio rampe rand rang
	ranke rasen rast rasur rat rate ratte rauch raum raupe regal regen reh reif reihe reim
	reis rente rest revue rhein riese riff rille rind ring rinne rippe riss robbe robe rock
	rodel rohr rolle roman rose ross rost rotor rubin rudel ruder ruf ruhe ruhm ruine rum
	rumpf rune rute saal saat sache sack safe saft saga sage sahne saite salat salbe salon
	salz samba samen sand satz saum sauna schaf schal schuh see segel segen sehne seide seife
	seil sekt senf sense serie show sieb sieg silo sinn sirup sitz skat ski smog snack
	socke sofa sog sohle sohn solo sonde sonne sorte spalt speck speer spiel spind spitz spore
	sporn sport spott sprit spur stab stadt stahl stall stamm star stau staub steg stein stern
	stich stiel stier stift stirn stock stoff stola stolz stopp stroh strom stube stufe stuhl sturm
	sturz sumpf suppe tabak tabu tacho tadel tafel tag takt tal tango tank tanne tante tanz
	tapir tarif tasse tat tatze tau taube taxi team tee teer teich teig teil teint tempo
	tenor test text thema thron tiara tick tiger tinte tipp tisch titel toast tofu toga ton
	tonne topas topf tor torf torso torte tour trab trakt trank traum trio tritt trog trost
	truhe trupp tube tuch tulpe turbo turm typ ufer uhr uhu ulk ulme unke vase vater
	verb vers verse video vieh villa viper virus visum vogel vokal volk waage wabe wache wachs
	wade waffe wagen wahl wal wald wall walze wand wange wanne wanze ware watt watte weber
	weg wehr weide wein welle welt werk wert wesen wespe weste wette wicht wiege wiese wild
	wind wink wirt witz woche wodka wolf wolke wolle wonne wort wurf wurm wurst yacht yoga
	zacke zahl zahn zange zar zaun zebra zeder zeh zehe zeile zeit zelle zelt zeuge ziege
	ziel zink zinn zins zitat zoll zone zoo zopf zuber zug zunft zunge zweig zwerg zwirn
`.trim().split(/\s+/);
