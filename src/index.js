/* =========================================================
   L'ORDRE DU NÉANT — Worker Cloudflare
   ---------------------------------------------------------
   Sert /api/ordre, la passerelle Discord. Tout le reste part
   vers les fichiers du dossier public/.

   Le jeton du bot ne quitte jamais le serveur : le navigateur
   n'appelle que cette adresse, qui renvoie des données déjà
   filtrées. Aucun identifiant Discord, aucune adresse, aucun
   avatar privé ne sort d'ici.

   Variables à déclarer dans Cloudflare Pages :
     DISCORD_TOKEN   jeton du bot, en variable chiffrée
     GUILD_ID        identifiant du serveur

   Réglages facultatifs :
     EFFECTIF_NOMS   "non" pour ne publier que les compteurs,
                     sans la liste nominative
   ========================================================= */

const API = 'https://discord.com/api/v10';
const CACHE_SECONDES = 300;

/* Échelons, du plus haut au plus bas. L'ordre fait foi pour
   l'affichage et pour ne retenir qu'un échelon par membre. */
const ECHELONS = [
  { nom: 'Séraphin',   rang: 5, voie: 'conféré'  },
  { nom: 'Archange',   rang: 4, voie: 'conféré'  },
  { nom: 'Ange',       rang: 3, voie: 'présence' },
  { nom: 'Sentinelle', rang: 2, voie: 'présence' },
  { nom: 'Paladin',    rang: 1, voie: 'présence' },
  { nom: 'Adepte',     rang: 0, voie: 'présence' },
];

const FONCTIONS = ['Ancien', 'Gardien', 'Missionnaire', 'Évangile'];

const DIVISIONS = [
  'Div. Logistique', 'Div. Extraction', 'Div. Combat', 'Div. Sécurité',
  'Div. Exploration', 'Div. Médicale', 'Div. Ingénierie', 'Div. Industrie',
];

/* Rôles de passage : comptés à part, hors de l'échelle. */
const PASSAGES = ['Initié', 'Postulant', 'Allié'];

/* L'Ordre Noir est une branche secrète : il ne sort jamais d'ici. */
const JAMAIS_PUBLIER = ['Ordre Noir', 'Système'];

async function discord(chemin, jeton) {
  const r = await fetch(API + chemin, {
    headers: {
      Authorization: 'Bot ' + jeton,
      'User-Agent': 'OrdreDuNeant (https://ordre-du-neant.fr, 1.0)',
    },
  });
  if (!r.ok) {
    throw new Error('Discord ' + r.status + ' sur ' + chemin);
  }
  return r.json();
}

/* --------------------------------------------------------
   Effectif : membres et rôles
   -------------------------------------------------------- */
async function lireEffectif(jeton, guilde, avecNoms) {
  const roles = await discord('/guilds/' + guilde + '/roles', jeton);
  const parId = new Map(roles.map((r) => [r.id, r.name]));

  /* La liste des membres se pagine par 1000. Un serveur d'org
     dépasse rarement quelques centaines, on plafonne à 5000
     pour ne jamais boucler indéfiniment. */
  const membres = [];
  let apres = '0';
  for (let page = 0; page < 5; page++) {
    const lot = await discord(
      '/guilds/' + guilde + '/members?limit=1000&after=' + apres, jeton);
    if (!lot.length) break;
    membres.push(...lot);
    apres = lot[lot.length - 1].user.id;
    if (lot.length < 1000) break;
  }

  const parEchelon = {};
  const parDivision = {};
  const parPassage = {};
  ECHELONS.forEach((e) => { parEchelon[e.nom] = 0; });
  DIVISIONS.forEach((d) => { parDivision[d] = 0; });
  PASSAGES.forEach((p) => { parPassage[p] = 0; });

  const liste = [];
  let recus = 0;
  /* Bienfaiteurs : membres qui boostent le serveur (premium_since). */
  let bienfaiteurs = 0;

  for (const m of membres) {
    if (m.user && m.user.bot) continue;
    if (m.premium_since) bienfaiteurs++;

    const noms = (m.roles || []).map((id) => parId.get(id)).filter(Boolean);
    if (noms.some((n) => JAMAIS_PUBLIER.indexOf(n) !== -1)) {
      /* Le membre reste compté, mais son appartenance clandestine
         n'apparaît pas : on retire simplement ces rôles. */
    }
    const visibles = noms.filter((n) => JAMAIS_PUBLIER.indexOf(n) === -1);

    const echelon = ECHELONS.find((e) => visibles.indexOf(e.nom) !== -1) || null;
    const fonctions = FONCTIONS.filter((f) => visibles.indexOf(f) !== -1);
    const divisions = DIVISIONS.filter((d) => visibles.indexOf(d) !== -1);
    const passage = PASSAGES.find((p) => visibles.indexOf(p) !== -1) || null;

    if (echelon) {
      recus++;
      parEchelon[echelon.nom]++;
      divisions.forEach((d) => { parDivision[d]++; });
    } else if (passage) {
      parPassage[passage]++;
    }

    if (avecNoms && echelon) {
      liste.push({
        nom: m.nick || (m.user && m.user.global_name) || (m.user && m.user.username) || '?',
        echelon: echelon.nom,
        rang: echelon.rang,
        voie: echelon.voie,
        fonctions: fonctions,
        divisions: divisions.map((d) => d.replace('Div. ', '')),
        depuis: m.joined_at || null,
        bienfaiteur: !!m.premium_since,
      });
    }
  }

  /* Tri : fonctions d'abord, puis échelon, puis ancienneté. */
  liste.sort((a, b) => {
    const fa = a.fonctions.length ? 1 : 0;
    const fb = b.fonctions.length ? 1 : 0;
    if (fa !== fb) return fb - fa;
    if (a.rang !== b.rang) return b.rang - a.rang;
    return String(a.depuis).localeCompare(String(b.depuis));
  });

  /* Identifiants gardés pour la présence, retirés avant publication
     (voir servirOrdre) : ils ne sortent jamais du Worker. */
  const interne = {
    humains: membres.filter((m) => m.user && !m.user.bot).map((m) => m.user.id),
    bots: membres.filter((m) => m.user && m.user.bot).map((m) => m.user.id),
    /* Le widget ne donne ni identifiant ni drapeau « bot », seulement
       un nom affiché : on garde tous les noms possibles des bots pour
       les reconnaître dans ses salons vocaux. */
    nomsBots: [].concat(...membres.filter((m) => m.user && m.user.bot).map((m) =>
      [m.nick, m.user.global_name, m.user.username].filter(Boolean))),
  };

  return {
    interne: interne,
    total: membres.filter((m) => !(m.user && m.user.bot)).length,
    recus: recus,
    bienfaiteurs: bienfaiteurs,
    parEchelon: parEchelon,
    parDivision: parDivision,
    parPassage: parPassage,
    membres: liste,
  };
}

/* --------------------------------------------------------
   Opérations : événements planifiés du serveur
   -------------------------------------------------------- */
async function lireOperations(jeton, guilde) {
  const bruts = await discord(
    '/guilds/' + guilde + '/scheduled-events?with_user_count=true', jeton);

  const TYPES = { 1: 'Vocal', 2: 'Scène', 3: 'Extérieur' };

  return bruts
    .filter((e) => e.status === 1 || e.status === 2)
    .sort((a, b) => String(a.scheduled_start_time).localeCompare(String(b.scheduled_start_time)))
    .slice(0, 8)
    .map((e) => ({
      nom: e.name,
      resume: (e.description || '').slice(0, 220),
      debut: e.scheduled_start_time,
      fin: e.scheduled_end_time || null,
      lieu: (e.entity_metadata && e.entity_metadata.location) || TYPES[e.entity_type] || null,
      inscrits: typeof e.user_count === 'number' ? e.user_count : null,
      encours: e.status === 2,
    }));
}

/* --------------------------------------------------------
   Opérations passées : relevées dans #calendrier-opérations
   --------------------------------------------------------
   Discord oublie un événement dès qu'il est terminé. Le bot, lui,
   poste chaque opération dans le salon du calendrier : ce salon
   sert d'archive. On y relit ses fiches « OPÉRATION : » et
   « ÉVÉNEMENT : » dont l'heure de fin est passée.
   -------------------------------------------------------- */
const ARCHIVES_MAX = 12;

function sansAccents(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

/* Les fiches plus anciennes ont un titre tout en capitales. */
function casse(t) {
  if (/[a-zà-ÿ]/.test(t)) return t;
  const bas = t.toLowerCase();
  return bas.charAt(0).toUpperCase() + bas.slice(1);
}

function lireFiche(m, maintenant) {
  if (!m.author || !m.author.bot || !m.embeds || !m.embeds.length) return null;
  const e = m.embeds[0];
  const t = String(e.title || '').match(/^(OP[ÉE]RATION|[ÉE]V[ÉE]NEMENT)\s*:\s*(.+)$/i);
  if (!t) return null;
  const champ = (nom) => (e.fields || []).find((f) => sansAccents(f.name) === sansAccents(nom));
  const quand = champ('Quand');
  const unix = quand && String(quand.value).match(/<t:(\d+)/);
  if (!unix) return null;
  const debut = Number(unix[1]) * 1000;
  const d = champ('Durée');
  const heures = d ? parseFloat(String(d.value).replace(',', '.')) : 2;
  const fin = debut + (isFinite(heures) ? heures : 2) * 3600e3;
  if (fin > maintenant) return null;
  const lien = String(e.url || '').match(/\/events\/\d+\/(\d+)/);
  const div = champ('Divisions') || champ('Pôle');
  const lieu = champ('Lieu');
  return {
    id: lien ? lien[1] : m.id,
    nom: casse(t[2].trim()).slice(0, 120),
    resume: String(e.description || '').slice(0, 220),
    debut: new Date(debut).toISOString(),
    fin: new Date(fin).toISOString(),
    lieu: lieu ? String(lieu.value).slice(0, 80) : null,
    divisions: div ? (String(div.value).split(',').length >= 8 ? 'Toutes les divisions' : String(div.value).slice(0, 120)) : null,
  };
}

async function lireArchives(jeton, guilde) {
  const salons = await discord('/guilds/' + guilde + '/channels', jeton);
  const salon = salons.find((c) => c.type === 0 && sansAccents(c.name) === 'calendrier operations');
  if (!salon) return [];
  const messages = await discord('/channels/' + salon.id + '/messages?limit=100', jeton);
  const maintenant = Date.now();
  const vus = new Set();
  return messages
    .map((m) => lireFiche(m, maintenant))
    .filter((f) => f && !vus.has(f.id) && vus.add(f.id))
    .sort((a, b) => b.debut.localeCompare(a.debut))
    .slice(0, ARCHIVES_MAX);
}

/* --------------------------------------------------------
   Présence : widget public du serveur
   Le widget doit être activé dans les paramètres du serveur.
   S'il ne l'est pas, on le dit au lieu d'échouer.
   -------------------------------------------------------- */
async function lirePresence(guilde, jeton, interne) {
  /* Mesuré en ligne : « 7 en ligne » pour 6 membres réellement
     connectés, et « en vocal » vide. Deux causes.

     1. approximate_presence_count compte tous les comptes en ligne,
        bots compris. Notre propre bot ne se connecte jamais (le Worker
        ne parle à Discord qu'en HTTP), mais les autres bots du serveur
        restent connectés en permanence. On les retire du compte.
     2. Le widget public, seule source du vocal, est refusé depuis
        Cloudflare. Le vocal se relève maintenant avec le jeton du bot,
        membre par membre (GET /guilds/:id/voice-states/:membre : 404
        quand il n'est pas en vocal). Ni noms ni salons : seulement le
        nombre, qui ne révèle rien d'un salon fermé. */
  const [rw, rc, rmoi] = await Promise.allSettled([
    fetch(API + '/guilds/' + guilde + '/widget.json', {
      headers: { 'User-Agent': 'OrdreDuNeant (https://ordre-du-neant.fr, 1.0)' },
    }),
    discord('/guilds/' + guilde + '?with_counts=true', jeton),
    discord('/users/@me', jeton),
  ]);

  const humains = (interne && interne.humains) || [];
  const bots = (interne && interne.bots) || [];
  const moi = rmoi.status === 'fulfilled' ? rmoi.value.id : null;
  /* Tous les bots sont retirés, le nôtre compris : GrilareX le voit
     connecté sur le serveur, il est donc compté par Discord comme
     n'importe quel autre compte en ligne. « En ligne » désigne les
     joueurs. */
  const autresBots = bots.length;
  void moi;

  let enLigne = null;
  if (rc.status === 'fulfilled' && typeof rc.value.approximate_presence_count === 'number') {
    enLigne = Math.max(0, rc.value.approximate_presence_count - autresBots);
  }

  /* Le vocal, relevé par le bot. Plafonné pour rester sous la limite
     de sous-requêtes d'un Worker ; au-delà, on s'en remet au widget. */
  let enVocal = null;
  if (humains.length && humains.length <= 40) {
    const etats = await Promise.all(humains.map((id) =>
      fetch(API + '/guilds/' + guilde + '/voice-states/' + id, {
        headers: {
          Authorization: 'Bot ' + jeton,
          'User-Agent': 'OrdreDuNeant (https://ordre-du-neant.fr, 1.0)',
        },
      }).then((r) => r.status === 200 ? r.json().then((v) => (v && v.channel_id ? 1 : 0))
        : (r.status === 404 ? 0 : null))
        .catch(() => null)));
    /* Un seul relevé en échec (limite de débit) et le chiffre serait
       faux : on préfère alors ne rien afficher. */
    if (etats.every((e) => e !== null)) {
      enVocal = etats.reduce((x, y) => x + y, 0);
    }
  }

  const widget = rw.status === 'fulfilled' ? rw.value : null;
  let salons = [];
  let statuts = null;
  let statutWidget = widget ? widget.status : 0;
  if (widget && widget.ok) {
    const w = await widget.json();
    const liste = (w.channels || []).map((c) => ({ id: c.id, nom: c.name, occupants: [] }));
    const parId = new Map(liste.map((x) => [x.id, x]));
    const reserve = { id: null, nom: 'Salon réservé', occupants: [] };
    /* Relevé en ligne : le seul occupant vocal affiché était « Vigie
       ODN », le bot lui-même, sous « Salon réservé ». Les bots sortent
       du détail des salons comme ils sortent des compteurs. */
    const nomsBots = new Set(((interne && interne.nomsBots) || []).map((x) => x.toLowerCase()));
    for (const m of w.members || []) {
      if (!m.channel_id) continue;
      if (nomsBots.has(String(m.username || '').toLowerCase())) continue;
      if (parId.has(m.channel_id)) parId.get(m.channel_id).occupants.push(m.username);
      else reserve.occupants.push(m.username);
    }
    /* En ligne, recompté sur la liste du widget. Relevé du 16 : Discord
       annonçait 5 connectés (approximate_presence_count), bot compris,
       pour 3 joueurs et le bot réellement en ligne. Ce compte est
       « approximatif » par définition et mis en cache chez Discord. La
       liste du widget donne chaque membre connecté avec son statut :
       on la compte, bots exclus, et on publie la répartition par statut
       pour pouvoir vérifier au lieu de supposer. */
    const presents = (w.members || []).filter((m) =>
      !nomsBots.has(String(m.username || '').toLowerCase()));
    if (presents.length < 99) {
      enLigne = presents.length;
      statuts = presents.reduce((acc, m) => {
        acc[m.status] = (acc[m.status] || 0) + 1; return acc;
      }, {});
    }
    salons = liste.filter((x) => x.occupants.length);
    if (reserve.occupants.length) salons.push(reserve);
    salons = salons.slice(0, 6);
    if (enVocal === null) {
      enVocal = (w.members || []).filter((m) => m.channel_id &&
        !nomsBots.has(String(m.username || '').toLowerCase())).length;
    }
    if (enLigne === null && typeof w.presence_count === 'number') {
      enLigne = Math.max(0, w.presence_count - autresBots);
    }
  }

  if (enLigne === null && enVocal === null) {
    return {
      disponible: false,
      raison: statutWidget === 403 ? 'widget-desactive' : 'indisponible',
      statutWidget: statutWidget,
    };
  }
  return {
    disponible: true,
    partiel: enVocal === null,
    raison: statutWidget === 403 ? 'widget-desactive' : (widget && widget.ok ? null : 'widget-indisponible'),
    statutWidget: statutWidget,
    enLigne: enLigne,
    enVocal: enVocal,
    salons: salons,
    statuts: statuts,
    source: statuts ? 'widget' : 'compte-approximatif',
    botsRetires: autresBots,
  };
}

/* --------------------------------------------------------
   Point d'entrée
   -------------------------------------------------------- */
/* Ressources dont la page de chantier a besoin pour s'afficher.
   Tout le reste est masqué tant que le chantier est levé. */
const LAISSEZ_PASSER = [
  '/assets/embleme.webp',
  '/assets/embleme-512.png',
  '/assets/embleme-360.webp',
  '/assets/embleme-48.png',
  '/assets/embleme-180.png',
  '/assets/banniere-monde.webp',
];

function instantOuverture(env) {
  const t = Date.parse(String(env.OUVERTURE || ''));
  return Number.isFinite(t) ? t : null;
}

function enChantier(env) {
  if (String(env.CHANTIER || 'non').toLowerCase() !== 'oui') return false;
  const ouverture = instantOuverture(env);
  return ouverture === null || Date.now() < ouverture;
}

function passeChantier(request, env) {
  const cle = env.CLE_CHANTIER;
  if (!cle) return false;
  const url = new URL(request.url);
  if (url.searchParams.get('passe') === cle) return 'a-poser';
  const biscuits = request.headers.get('Cookie') || '';
  return biscuits.split(';').some((c) => c.trim() === 'passage=' + cle);
}

/* Page de chantier, avec l'heure d'ouverture et l'heure du serveur
   glissées dedans : le compte à rebours ne dépend pas de l'horloge,
   parfois fausse, de l'appareil du visiteur. En mode essai, la page ne
   mène pas au site à zéro : elle rejoue. */
async function pageChantier(env, origine, ouverture, essai) {
  const page = await env.ASSETS.fetch(new URL('/chantier.html', origine));
  const texte = (await page.text())
    .replace('{{OUVERTURE}}', String(ouverture || ''))
    .replace('{{MAINTENANT}}', String(Date.now()))
    .replace('{{ESSAI}}', essai ? '1' : '');
  return new Response(texte, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    /* Le site ne vit qu'en https. Sans cette redirection, l'adresse en
       http répond quand même et Google explore deux fois chaque page
       pour n'en garder qu'une : du budget d'exploration dépensé pour
       rien, sur un site qui attend justement d'être exploré. */
    if (url.protocol === 'http:') {
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }

    /* Répétition de l'ouverture : /apercu-ouverture?secondes=15 joue le
       compte à rebours et son animation, sans rien ouvrir. */
    if (url.pathname === '/apercu-ouverture') {
      const secondes = Math.min(86400, Math.max(3, parseInt(url.searchParams.get('secondes'), 10) || 15));
      return pageChantier(env, url.origin, Date.now() + secondes * 1000, true);
    }

    if (enChantier(env)) {
      const laisser = passeChantier(request, env);

      if (laisser === 'a-poser') {
        /* Le sésame arrive par l'adresse : on le dépose en cookie et on
           renvoie sur la page nue, pour qu'il ne traîne pas dans la barre
           d'adresse ni dans l'historique partagé. */
        return new Response(null, {
          status: 302,
          headers: {
            Location: url.pathname,
            'Set-Cookie': 'passage=' + env.CLE_CHANTIER +
              '; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax',
          },
        });
      }

      if (!laisser) {
        const chemin = url.pathname;
        const autorise = LAISSEZ_PASSER.indexOf(chemin) !== -1 ||
          chemin.startsWith('/polices/') || chemin.startsWith('/assets/saut/') ||
          /* la flotte du saut : moteur 3D, décodeur et coques du site */
          chemin.startsWith('/vendor/') || chemin.startsWith('/coques/') ||
          ['/coques.js', '/coque-ouvriere.js', '/travaux.js'].indexOf(chemin) !== -1;

        /* Un robot qui demande robots.txt doit lire un refus, pas la
           page de chantier servie en HTML. */
        if (chemin === '/robots.txt') {
          return new Response('User-agent: *\nDisallow: /\n', {
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          });
        }

        if (!autorise) {
          return pageChantier(env, url.origin, instantOuverture(env), false);
        }
      }
    }

    if (url.pathname === '/api/ordre') {
      return servirOrdre(request, env, ctx);
    }
    /* Le marché : prix des minerais et des marchandises. Le bot lit
       la même adresse, pour que Discord et le site disent la même
       chose au même moment.

       Le filet : sans lui, une erreur ici rendait la page d'erreur de
       Cloudflare, en anglais et sans rien dire de ce qui a cassé. Le
       site et le bot reçoivent maintenant la raison en clair, et le
       bot garde son dernier message au lieu d'afficher du vide. */
    /* Sonde de déploiement : /api/marche?sonde=1 répond sans rien
       appeler d'autre. Elle dit quelle version tourne vraiment et si
       le module du marché est bien arrivé dans le paquet déployé.
       Sans elle, impossible de distinguer « le code casse » de « le
       code déployé n'est pas celui du dépôt ». */
    if (url.pathname === '/api/marche' && url.searchParams.get('sonde') === '1') {
      return reponse({
        sonde: 'marche-4',
        servirMarche: typeof servirMarche,
        servirMarcheHistorique: typeof servirMarcheHistorique,
        constante: typeof MARCHE_CACHE_SECONDES,
      }, 200, 0);
    }

    if (url.pathname === '/api/marche' || url.pathname === '/api/marche/historique') {
      try {
        return url.pathname === '/api/marche'
          ? await servirMarche(request, env, ctx)
          : await servirMarcheHistorique(request, env, ctx);
      } catch (e) {
        return reponse({
          erreur: 'marche',
          message: String((e && e.message) || e),
          pile: String((e && e.stack) || '').split('\n').slice(0, 4),
        }, 502, 0);
      }
    }
    /* La veille : nouvelles du verse, état des serveurs et vidéos
       officielles, relevés ici plutôt que par le bot. */
    if (url.pathname === '/api/veille') {
      try {
        return await servirVeille(request, env, ctx);
      } catch (e) {
        return reponse({
          erreur: 'veille',
          message: String((e && e.message) || e),
          pile: String((e && e.stack) || '').split('\n').slice(0, 4),
        }, 502, 0);
      }
    }

    if (url.pathname === '/api/radio') {
      return servirRadio(request, env, ctx);
    }
    if (url.pathname === '/api/radio/flux') {
      return relayerFlux(request, env, ctx);
    }

    /* Les fichiers de public/ sont normalement servis avant même
       d'atteindre le Worker. Ce renvoi couvre le reste, et produit
       le 404 des assets pour une adresse inconnue. */
    /* « fichier » et non « reponse » : une variable locale du même nom
       que la fonction reponse() plus bas l'éclipsait dans toute la
       méthode. Toute utilisation de reponse() avant cette ligne levait
       alors « Cannot access before initialization », c'est-à-dire la
       page d'erreur 1101 de Cloudflare, sans autre explication. */
    const fichier = await env.ASSETS.fetch(request);

    /* Adresse inconnue : la page 404 de l'Ordre, avec son vrai statut,
       plutôt que la réponse vide de Cloudflare. Seulement pour une
       page demandée par un navigateur ; un fichier manquant (image,
       script) garde un 404 nu. */
    if (fichier.status === 404 && request.method === 'GET' &&
        (request.headers.get('Accept') || '').includes('text/html')) {
      const page = await env.ASSETS.fetch(new URL('/404.html', url.origin));
      if (page.ok) {
        return new Response(page.body, {
          status: 404,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
            'X-Robots-Tag': 'noindex',
          },
        });
      }
    }

    /* Pages, scripts et feuille de style : toujours revalidés. Sans
       consigne explicite, un navigateur ou une règle de cache de la
       zone pouvait resservir l'ancien code après un déploiement, et
       rien ne changeait à l'écran. La revalidation coûte un 304 quand
       rien n'a bougé. Les coques, polices, images et bibliothèques
       gardent leur cache long (voir _headers). */
    if (aRevalider(url.pathname)) {
      const entetes = new Headers(fichier.headers);
      entetes.set('Cache-Control', 'no-cache');
      return new Response(fichier.body, {
        status: fichier.status, statusText: fichier.statusText, headers: entetes,
      });
    }
    return fichier;
  },
};

function aRevalider(chemin) {
  if (/^\/(coques|polices|assets|vendor|galerie)\//.test(chemin)) return false;
  return !/\.[a-z0-9]+$/i.test(chemin) || /\.(html|js|css|json|xml)$/i.test(chemin);
}

async function servirOrdre(request, env, ctx) {
  const jeton = env.DISCORD_TOKEN;
  const guilde = env.GUILD_ID;
  const avecNoms = String(env.EFFECTIF_NOMS || 'oui').toLowerCase() !== 'non';

  if (!jeton || !guilde) {
    return reponse({
      erreur: 'configuration',
      message: "DISCORD_TOKEN ou GUILD_ID n'est pas déclaré dans les réglages du Worker.",
    }, 500, 0);
  }

  /* Le cache de périphérie évite de solliciter Discord à chaque
     visite : une réponse est réutilisée pendant cinq minutes. */
  const cache = caches.default;
  const cle = new Request(new URL(request.url).origin + '/api/ordre', { method: 'GET' });
  const garde = await cache.match(cle);
  if (garde) return garde;

  /* L'effectif d'abord : la présence a besoin de la liste des
     membres pour relever le vocal et retirer les bots. */
  const [eff, ope, arc] = await Promise.allSettled([
    lireEffectif(jeton, guilde, avecNoms),
    lireOperations(jeton, guilde),
    lireArchives(jeton, guilde),
  ]);
  const interne = eff.status === 'fulfilled' ? eff.value.interne : null;
  if (eff.status === 'fulfilled') delete eff.value.interne;
  const [pre] = await Promise.allSettled([lirePresence(guilde, jeton, interne)]);

  const corps = {
    maj: new Date().toISOString(),
    effectif: eff.status === 'fulfilled' ? eff.value : { erreur: String((eff.reason && eff.reason.message) || eff.reason) },
    operations: ope.status === 'fulfilled' ? ope.value : { erreur: String((ope.reason && ope.reason.message) || ope.reason) },
    archives: arc.status === 'fulfilled' ? arc.value : { erreur: String((arc.reason && arc.reason.message) || arc.reason) },
    presence: pre.status === 'fulfilled' ? pre.value : { disponible: false, raison: 'indisponible' },
  };

  const sortie = reponse(corps, 200, CACHE_SECONDES);
  ctx.waitUntil(cache.put(cle, sortie.clone()));
  return sortie;
}

function reponse(corps, statut, secondes) {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=' + secondes + ', s-maxage=' + secondes,
      'Access-Control-Allow-Origin': 'https://ordre-du-neant.fr',
    },
  });
}


/* --------------------------------------------------------
   Radio de l'Ordre
   --------------------------------------------------------
   Vigie ODN joue une webradio dans le salon « Radio de l'Ordre » et
   tient à jour, dans la discussion de ce salon, une fiche titrée
   RADIO DE L'ORDRE dont le lien est l'adresse du flux (voir
   publierStation dans le code du bot). On relit cette fiche pour
   savoir quelle station tourne, puis on lit le titre en cours dans
   les métadonnées ICY du flux lui-même.

   Seize stations ne diffusent qu'en http : un navigateur refuse de
   les jouer depuis une page https. Pour celles-là, le son passe par
   /api/radio/flux, qui ne relaie QUE la station en cours : ce n'est
   pas un proxy ouvert.
   -------------------------------------------------------- */
const TITRE_FICHE_RADIO = "RADIO DE L'ORDRE";
const RADIO_CACHE_SECONDES = 20;

function normaliserNom(n) {
  return String(n || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[’'`]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim();
}

async function lireStation(env) {
  const jeton = env.DISCORD_TOKEN, guilde = env.GUILD_ID;
  if (!jeton || !guilde) throw new Error('configuration');
  const [salons, moi] = await Promise.all([
    discord('/guilds/' + guilde + '/channels', jeton),
    discord('/users/@me', jeton),
  ]);
  const salon = salons.find((c) => c.type === 2 && normaliserNom(c.name) === normaliserNom("Radio de l'Ordre"));
  if (!salon) return null;
  const messages = await discord('/channels/' + salon.id + '/messages?limit=30', jeton);
  const fiche = messages.find((m) => m.author && m.author.id === moi.id &&
    m.embeds && m.embeds[0] && m.embeds[0].title === TITRE_FICHE_RADIO && m.embeds[0].url);
  if (!fiche) return null;
  const e = fiche.embeds[0];
  const champ = (nom) => ((e.fields || []).find((f) => f.name === nom) || {}).value || null;
  const desc = String(e.description || '').split('\n')[1] || '';
  return {
    nom: champ('Station'),
    genre: champ('Genre'),
    description: desc.replace(/^\*|\*$/g, ''),
    flux: e.url,
    depuis: fiche.edited_timestamp || fiche.timestamp,
  };
}

/* Lit le titre en cours dans le flux : on demande les métadonnées ICY,
   on lit jusqu'au premier bloc (icy-metaint octets de son, un octet de
   longueur, puis le texte), et on coupe. Quelques dizaines de Ko. */
async function lireTitre(flux) {
  const ctrl = new AbortController();
  const minuterie = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(flux, {
      headers: { 'Icy-MetaData': '1', 'User-Agent': 'OrdreDuNeant (https://ordre-du-neant.fr, 1.0)' },
      signal: ctrl.signal,
    });
    const intervalle = parseInt(r.headers.get('icy-metaint') || '', 10);
    const nomFlux = r.headers.get('icy-name');
    if (!r.ok || !r.body || !intervalle || intervalle > 200000) {
      ctrl.abort();
      return { titre: null, nomFlux: nomFlux };
    }
    const lecteur = r.body.getReader();
    const morceaux = [];
    let recu = 0, attendu = intervalle + 1, texte = null;
    while (true) {
      const { value, done } = await lecteur.read();
      if (done) break;
      morceaux.push(value); recu += value.length;
      if (recu >= attendu) {
        const tout = new Uint8Array(recu);
        let o = 0; for (const m of morceaux) { tout.set(m, o); o += m.length; }
        const longueur = tout[intervalle] * 16;
        if (longueur === 0) { texte = ''; break; }
        attendu = intervalle + 1 + longueur;
        if (recu >= attendu) {
          texte = new TextDecoder('utf-8').decode(tout.slice(intervalle + 1, attendu));
          break;
        }
      }
    }
    lecteur.cancel().catch(() => {});
    ctrl.abort();
    const m = /StreamTitle='(.*?)';/.exec(texte || '');
    return { titre: m && m[1] ? m[1].trim() : null, nomFlux: nomFlux };
  } catch (e) {
    return { titre: null, nomFlux: null };
  } finally {
    clearTimeout(minuterie);
  }
}

async function servirRadio(request, env, ctx) {
  const cache = caches.default;
  const cle = new Request(new URL(request.url).origin + '/api/radio', { method: 'GET' });
  const garde = await cache.match(cle);
  if (garde) return garde;

  let corps;
  try {
    const station = await lireStation(env);
    if (!station) {
      corps = { disponible: false, raison: 'aucune-fiche' };
    } else {
      const lu = await lireTitre(station.flux);
      let artiste = null, titre = lu.titre;
      if (titre && titre.indexOf(' - ') > 0) {
        artiste = titre.slice(0, titre.indexOf(' - ')).trim();
        titre = titre.slice(titre.indexOf(' - ') + 3).trim();
      }
      corps = {
        disponible: true,
        maj: new Date().toISOString(),
        station: { nom: station.nom, genre: station.genre, description: station.description },
        artiste: artiste,
        titre: titre,
        /* https : lu directement par le navigateur ; http : relayé. */
        ecoute: /^https:/i.test(station.flux) ? station.flux : '/api/radio/flux',
        cle: station.flux,
      };
    }
  } catch (e) {
    corps = { disponible: false, raison: 'indisponible' };
  }
  const sortie = new Response(JSON.stringify(corps), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=' + RADIO_CACHE_SECONDES + ', s-maxage=' + RADIO_CACHE_SECONDES,
    },
  });
  ctx.waitUntil(cache.put(cle, sortie.clone()));
  return sortie;
}

async function relayerFlux(request, env, ctx) {
  /* La station vient d'abord du relevé en cache de /api/radio, pour ne
     pas interroger Discord à chaque auditeur qui appuie sur lecture. */
  let station = null;
  const garde = await caches.default.match(new Request(new URL(request.url).origin + '/api/radio'));
  if (garde) {
    const d = await garde.json().catch(() => null);
    if (d && d.cle) station = { flux: d.cle };
  }
  if (!station) {
    try { station = await lireStation(env); } catch (e) { station = null; }
  }
  if (!station || !/^http:/i.test(station.flux)) {
    return new Response('Aucun flux à relayer.', { status: 404 });
  }
  const amont = await fetch(station.flux, {
    headers: { 'User-Agent': 'OrdreDuNeant (https://ordre-du-neant.fr, 1.0)' },
  });
  if (!amont.ok || !amont.body) {
    return new Response('Flux indisponible.', { status: 502 });
  }
  return new Response(amont.body, {
    headers: {
      'Content-Type': amont.headers.get('Content-Type') || 'audio/mpeg',
      'Cache-Control': 'no-store',
    },
  });
}


/* --------------------------------------------------------
   LE MARCHÉ  (minerais et commerce)
   --------------------------------------------------------
   Prix des minerais et des marchandises, relevés par les
   joueurs et publiés par UEX Corp (uexcorp.space). On ne
   recopie pas leur site : on lit leur API, on garde Stanton,
   Pyro et Nyx, on écarte les relevés douteux, et on en tire
   deux choses :

     - pour l'Extraction : où vendre chaque minerai, brut ou
       raffiné, et si le raffinage vaut la peine ;
     - pour la Logistique : les routes d'achat et revente qui
       rapportent, avec le stock disponible.

   Le bot lit la même adresse que le site : les prix affichés
   sur Discord et sur le site sont les mêmes, calculés une
   seule fois et gardés en cache de périphérie.

   Les relevés viennent de joueurs : un prix peut être faux ou
   vieux. D'où les garde-fous plus bas, et la date de relevé
   affichée partout.
   -------------------------------------------------------- */

const UEX = 'https://api.uexcorp.space/2.0';

const MARCHE_CACHE_SECONDES = 900;

/* Les trois systèmes ouverts au jeu. L'API en connaît quatre-vingt-seize,
   dont la plupart n'existent pas encore. */
const SYSTEMES = { 68: 'Stanton', 64: 'Pyro', 55: 'Nyx' };

const JOUR = 86400;
/* Un relevé de comptoir plus vieux que ça ne dit plus rien d'utile :
   les prix d'achat et de revente bougent à chaque correctif. */
const AGE_MAX = 21 * JOUR;
/* Le minerai brut, lui, se vend au tarif fixe des raffineries. Ces
   tarifs ne bougent pour ainsi dire jamais, et les relevés d'UEX ont
   souvent un à deux ans. Les écarter au même seuil que les comptoirs
   vidait la colonne « brut » de presque tout le tableau : vingt-trois
   minerais sur trente-six n'avaient plus aucun prix. On les garde,
   avec leur date affichée, pour que chacun juge. */
const AGE_MAX_BRUT = 760 * JOUR;
/* Sans stock, une route ne vaut rien : on ne remplit pas une soute
   avec quatre SCU. */
const STOCK_MIN = 50;

/* UEX bégaie de temps en temps, comme RSI : une seconde tentative
   deux secondes plus tard efface la plupart de ces hoquets. */
async function uex(chemin, essais = 2) {
  let derniere;
  for (let i = 0; i < essais; i += 1) {
    try {
      const r = await fetch(UEX + chemin, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'OrdreDuNeant (https://ordre-du-neant.fr, 1.0)',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error('UEX ' + r.status + ' sur ' + chemin);
      const j = await r.json();
      if (j.status !== 'ok' || !Array.isArray(j.data)) {
        throw new Error('UEX réponse inattendue sur ' + chemin);
      }
      return j.data;
    } catch (e) {
      derniere = e;
      if (i + 1 < essais) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw derniere;
}

/* Nom court et lisible d'un comptoir : « Area 18 · TDD » plutôt que
   « TDD - Trade and Development Division - Area 18 ». */
function lieuDe(t) {
  return t.city_name || t.outpost_name || t.space_station_name ||
         t.moon_name || t.planet_name || t.orbit_name || t.star_system_name || '';
}

function nomComptoir(t) {
  const brut = t.nickname || t.name || '';
  const lieu = lieuDe(t);
  /* Le nom répète souvent le lieu : on ne le dit pas deux fois. */
  const court = brut.replace(/\s*[-–]\s*/g, ' - ').replace(new RegExp('\\s*-?\\s*' + lieu.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i'), '').trim();
  return court || brut;
}

function comptoirPublic(t) {
  return {
    nom: nomComptoir(t),
    lieu: lieuDe(t),
    systeme: SYSTEMES[t.id_star_system] || t.star_system_name || '',
    joueur: !!t.is_player_owned,
    raffinerie: !!t.is_refinery,
  };
}

/* Un relevé est retenu s'il est récent et si son prix ne sort pas
   d'un rêve : quatre fois la moyenne, c'est une faute de frappe,
   pas une occasion. */
function fraisEtCredible(p, sens, maintenant, ageMax = AGE_MAX) {
  const date = p.date_modified || p.date_added || 0;
  if (!date || maintenant - date > ageMax) return false;
  const prix = sens === 'achat' ? p.price_buy : p.price_sell;
  const moyenne = sens === 'achat' ? p.price_buy_avg : p.price_sell_avg;
  if (!(prix > 0)) return false;
  if (moyenne > 0) {
    if (prix > moyenne * 2.5) return false;
    if (sens === 'achat' && prix < moyenne * 0.35) return false;
  }
  return true;
}

function offre(p, t, sens) {
  return {
    /* Les deux identifiants servent à la fiche de la page : ce sont
       eux qui vont chercher l'historique du prix à ce comptoir. */
    idMarchandise: p.id_commodity,
    idComptoir: t.id,
    prix: sens === 'achat' ? p.price_buy : p.price_sell,
    moyenne: Math.round(sens === 'achat' ? p.price_buy_avg : p.price_sell_avg) || null,
    scu: sens === 'achat' ? (p.scu_buy || 0) : (p.scu_sell || p.scu_sell_stock || 0),
    maj: (p.date_modified || p.date_added || 0) * 1000,
    comptoir: comptoirPublic(t),
  };
}

const parPrix = (sens) => (a, b) => (sens === 'achat' ? a.prix - b.prix : b.prix - a.prix);

function construireMarche(brut) {
  const { marchandises, comptoirs, comptoirsBruts, prix, prixBruts } = brut;
  const maintenant = Math.floor(Date.now() / 1000);

  const T = new Map();
  [...comptoirs, ...comptoirsBruts].forEach((t) => {
    if (SYSTEMES[t.id_star_system]) T.set(t.id, t);
  });

  const M = new Map();
  marchandises.forEach((m) => M.set(m.id, m));

  /* ---- 1. Les offres, marchandise par marchandise ---- */
  const achats = new Map();
  const ventes = new Map();
  const ventesBrutes = new Map();

  const ranger = (carte, id, o) => {
    if (!carte.has(id)) carte.set(id, []);
    carte.get(id).push(o);
  };

  prix.forEach((p) => {
    const t = T.get(p.id_terminal);
    if (!t) return;
    if (p.status_buy > 0 && fraisEtCredible(p, 'achat', maintenant)) ranger(achats, p.id_commodity, offre(p, t, 'achat'));
    if (p.status_sell > 0 && fraisEtCredible(p, 'vente', maintenant)) ranger(ventes, p.id_commodity, offre(p, t, 'vente'));
  });

  prixBruts.forEach((p) => {
    const t = T.get(p.id_terminal);
    if (!t) return;
    if (fraisEtCredible(p, 'vente', maintenant, AGE_MAX_BRUT)) ranger(ventesBrutes, p.id_commodity, offre(p, t, 'vente'));
  });

  [achats, ventes, ventesBrutes].forEach((carte, i) => {
    carte.forEach((liste) => liste.sort(parPrix(i === 0 ? 'achat' : 'vente')));
  });

  /* ---- 2. Extraction : chaque minerai, brut et raffiné ---- */
  const parNom = new Map();
  marchandises.forEach((m) => parNom.set(m.name.toLowerCase(), m));

  /* « Pas de prix » ne veut pas dire la même chose selon les cas : soit
     personne n'a relevé le prix depuis longtemps, soit cette forme ne
     se vend nulle part. Le Diamant brut, le Jaclium raffiné n'existent
     sur aucun comptoir, et annoncer « pas de relevé » laissait croire
     à un trou dans les données. On regarde donc tout le jeu de
     données, avant filtre de système et d'âge, pour savoir si la forme
     se négocie quelque part. */
  const negocieBrut = new Set();
  prixBruts.forEach((p) => { if (p.price_sell > 0) negocieBrut.add(p.id_commodity); });
  prix.forEach((p) => { if (p.price_sell > 0) negocieBrut.add(p.id_commodity); });
  const negocieComptoir = new Set();
  prix.forEach((p) => { if (p.price_sell > 0) negocieComptoir.add(p.id_commodity); });

  /* Ce que l'API range en « brut » ne sort pas tout d'un gisement :
     la glace de carburant, les gravats de chantier et les déchets
     n'intéressent pas l'Extraction. */
  const HORS_MINAGE = ['Ammonia', 'Quantum Fuel', 'Inert Materials', 'Decari Pod', 'Wuotan Seed'];
  const minable = (m) => m.is_raw && m.is_available &&
    !HORS_MINAGE.includes(m.name) && !/^construction /i.test(m.name) &&
    !['Scrap', 'Waste', 'Fuel'].includes(m.kind);

  const minerais = marchandises
    .filter(minable)
    .map((m) => {
      /* Deux écritures pour la même chose : « Beryl (Raw) » et
         « Gold (Ore) ». Les gemmes, elles, n'ont pas de suffixe et
         se vendent telles quelles. */
      const socle = m.name.replace(/\s*\((raw|ore)\)\s*$/i, '').trim();
      const raffine = socle.toLowerCase() === m.name.toLowerCase() ? null : (parNom.get(socle.toLowerCase()) || null);
      /* Une pierre brute se vend à la raffinerie, une gemme au
         comptoir : on regarde les deux listes. */
      const brutes = [...(ventesBrutes.get(m.id) || []), ...(ventes.get(m.id) || [])]
        .sort(parPrix('vente'))
        .slice(0, 5);
      const nettes = raffine ? (ventes.get(raffine.id) || []).slice(0, 5) : [];
      const gemme = !raffine;
      const gain = brutes[0] && nettes[0]
        ? Math.round(((nettes[0].prix - brutes[0].prix) / brutes[0].prix) * 100)
        : null;
      return {
        nom: socle,
        code: m.code,
        nature: m.kind,
        gemme,
        /* Ce que le marché connaît de cette matière, indépendamment
           des relevés récents. */
        brutNegocie: negocieBrut.has(m.id),
        raffineNegocie: !!raffine && negocieComptoir.has(raffine.id),
        brut: brutes,
        raffine: nettes,
        gainRaffinage: gain,
      };
    })
    .filter((x) => x.brut.length || x.raffine.length)
    .sort((a, b) => (b.raffine[0]?.prix || b.brut[0]?.prix || 0) - (a.raffine[0]?.prix || a.brut[0]?.prix || 0));

  /* ---- 3. Logistique : acheter ici, revendre là ---- */
  const routes = [];
  achats.forEach((listeA, id) => {
    const m = M.get(id);
    const listeV = ventes.get(id);
    if (!m || !listeV || !listeV.length) return;

    /* Sans stock à l'achat, la route n'existe que sur le papier :
       deux SCU d'une denrée rare donnaient les « meilleures » routes
       du classement, et personne ne pouvait les faire. Pareil à la
       revente : un comptoir qui ne demande rien n'achètera rien. */
    const achat = listeA.find((o) => o.scu >= STOCK_MIN);
    if (!achat) return;
    const vente = listeV.find((o) => o.comptoir.nom !== achat.comptoir.nom && o.scu > 0);
    if (!vente) return;
    const gain = vente.prix - achat.prix;
    if (gain <= 0) return;

    routes.push({
      marchandise: m.name,
      code: m.code,
      nature: m.kind,
      illegal: !!m.is_illegal,
      scuParUnite: m.weight_scu || 1,
      achat,
      vente,
      gain,
      marge: Math.round((gain / achat.prix) * 100),
      interSysteme: achat.comptoir.systeme !== vente.comptoir.systeme,
    });
  });
  /* La contrebande se négocie mal en convoi : elle reste dans les
     données, marquée, mais ne tient pas le haut du classement. Les
     deux listes sont coupées séparément, sinon les quarante premières
     places étaient toutes légales et la case « afficher les
     marchandises illégales » de la page ne montrait jamais rien. */
  routes.sort((a, b) => b.gain - a.gain);
  const routesPubliees = routes.filter((r) => !r.illegal).slice(0, 40)
    .concat(routes.filter((r) => r.illegal).slice(0, 10));

  /* ---- 4. Le tableau complet, pour la page du site ---- */
  const tableau = marchandises
    .filter((m) => m.is_available && (achats.has(m.id) || ventes.has(m.id) || ventesBrutes.has(m.id)))
    .map((m) => ({
      nom: m.name,
      code: m.code,
      nature: m.kind,
      illegal: !!m.is_illegal,
      minerai: !!m.is_mineral,
      brute: !!m.is_raw,
      scu: m.weight_scu || 1,
      wiki: m.wiki || null,
      achats: (achats.get(m.id) || []).slice(0, 4),
      ventes: ((m.is_raw ? ventesBrutes.get(m.id) : ventes.get(m.id)) || []).slice(0, 6),
      id: m.id,
    }))
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));

  return {
    maj: new Date().toISOString(),
    source: { nom: 'UEX Corp', url: 'https://uexcorp.space' },
    systemes: Object.values(SYSTEMES),
    reglages: {
      ageMaxJours: AGE_MAX / JOUR,
      ageMaxBrutJours: AGE_MAX_BRUT / JOUR,
      stockMin: STOCK_MIN,
    },
    minerais,
    routes: routesPubliees,
    tableau,
  };
}

/* --------------------------------------------------------
   L'histoire des prix
   --------------------------------------------------------
   UEX ne garde que cinq relevés par comptoir : de quoi voir
   si un prix vient de bouger, pas de quoi suivre une tendance.
   On garde donc notre propre trace, un instantané par jour,
   dans l'espace KV du Worker.

   Sans espace KV déclaré, tout ce qui suit ne fait rien : le
   site marche comme avant, avec les seuls relevés d'UEX. Pour
   l'activer, déclarer un espace KV nommé MARCHE_HISTOIRE.
   -------------------------------------------------------- */
const JOURS_GARDES = 180;

const jourDe = (d) => new Date(d).toISOString().slice(0, 10);

async function noterInstantane(env, marche) {
  if (!env.MARCHE_HISTOIRE) return;
  const jour = jourDe(Date.now());
  const deja = await env.MARCHE_HISTOIRE.get('jour:' + jour);
  if (deja) return;

  /* Un instantané ne garde que l'essentiel : le meilleur prix de
     vente et le meilleur prix d'achat du jour, par marchandise.
     Tout le détail des comptoirs ferait des mégaoctets pour rien. */
  const releve = {};
  marche.tableau.forEach((m) => {
    const vente = m.ventes[0]?.prix ?? 0;
    const achat = m.achats[0]?.prix ?? 0;
    if (!vente && !achat) return;
    releve[m.id] = [vente, achat];
  });

  await env.MARCHE_HISTOIRE.put('jour:' + jour, JSON.stringify(releve), {
    expirationTtl: JOURS_GARDES * 86400,
  });

  /* Un index des jours connus, pour relire sans lister la base. */
  const brut = await env.MARCHE_HISTOIRE.get('jours');
  const jours = brut ? JSON.parse(brut) : [];
  if (!jours.includes(jour)) {
    jours.push(jour);
    jours.sort();
    while (jours.length > JOURS_GARDES) jours.shift();
    await env.MARCHE_HISTOIRE.put('jours', JSON.stringify(jours));
  }
}

async function histoireGardee(env, idMarchandise) {
  if (!env.MARCHE_HISTOIRE) return [];
  const brut = await env.MARCHE_HISTOIRE.get('jours');
  if (!brut) return [];
  const jours = JSON.parse(brut).slice(-90);
  const lus = await Promise.all(jours.map((j) => env.MARCHE_HISTOIRE.get('jour:' + j)));
  const serie = [];
  lus.forEach((texte, i) => {
    if (!texte) return;
    const releve = JSON.parse(texte);
    const valeur = releve[idMarchandise];
    if (!valeur) return;
    serie.push({ date: Date.parse(jours[i] + 'T12:00:00Z'), vente: valeur[0], achat: valeur[1], garde: true });
  });
  return serie;
}

async function servirMarche(request, env, ctx) {
  const cache = caches.default;
  const cle = new Request(new URL(request.url).origin + '/api/marche', { method: 'GET' });
  const garde = await cache.match(cle);
  if (garde) return garde;

  /* Même traitement que la veille : un hoquet d'UEX ne doit ni vider
     les salons ni réveiller le commandement. On garde le dernier bon
     relevé et on le ressert en le disant. */
  const { etat, valeur } = await avecRepli(env, 'marche', async () => {
    const [marchandises, comptoirs, comptoirsBruts, prix, prixBruts] = await Promise.all([
      uex('/commodities'),
      uex('/terminals?type=commodity'),
      uex('/terminals?type=commodity_raw'),
      uex('/commodities_prices_all'),
      uex('/commodities_raw_prices_all'),
    ]);
    return construireMarche({ marchandises, comptoirs, comptoirsBruts, prix, prixBruts });
  });

  /* Ni relevé ni copie utilisable : là seulement, c'est une panne. */
  if (!valeur) {
    return reponse({ erreur: 'marche', message: etat.erreur }, 502, 60);
  }

  const corps = etat.repli
    ? { ...valeur, repli: true, depuis: etat.depuis, erreur: etat.erreur }
    : valeur;

  /* L'instantané part en arrière-plan : il ne doit pas retarder
     la réponse, et un échec de KV ne doit rien casser. Une copie
     resservie ne crée pas de point d'histoire, elle en a déjà un. */
  if (!etat.repli) {
    ctx.waitUntil(noterInstantane(env, corps).catch((e) => console.error('histoire marché:', e.message)));
  }

  /* Une réponse bâtie sur une copie se garde moins longtemps : on
     veut retenter UEX dans les deux minutes. */
  const sortie = reponse(corps, 200, etat.repli ? 120 : MARCHE_CACHE_SECONDES);
  ctx.waitUntil(cache.put(cle, sortie.clone()));
  return sortie;
}

/* L'historique d'un prix, comptoir par comptoir : c'est ce qui trace
   les courbes de la page. UEX exige les deux identifiants. */
async function servirMarcheHistorique(request, env, ctx) {
  const url = new URL(request.url);
  const c = parseInt(url.searchParams.get('marchandise'), 10);
  const t = parseInt(url.searchParams.get('comptoir'), 10);
  if (!c || !t) return reponse({ erreur: 'parametres', message: 'marchandise et comptoir sont requis' }, 400, 0);

  const cache = caches.default;
  const cle = new Request(url.origin + '/api/marche/historique?marchandise=' + c + '&comptoir=' + t, { method: 'GET' });
  const garde = await cache.match(cle);
  if (garde) return garde;

  let releves;
  try {
    releves = await uex('/commodities_prices_history?id_commodity=' + c + '&id_terminal=' + t);
  } catch (e) {
    return reponse({ erreur: 'historique', message: String(e && e.message || e) }, 502, 60);
  }

  const recents = releves.map((r) => ({
    date: (r.date_added || 0) * 1000,
    achat: r.price_buy || 0,
    vente: r.price_sell || 0,
    stock: r.scu_sell_stock || 0,
    version: r.game_version || null,
  }));

  /* Nos instantanés d'abord, les relevés d'UEX ensuite : les
     premiers donnent la tendance, les seconds le détail récent. */
  const gardes = await histoireGardee(env, c).catch(() => []);
  const corps = {
    maj: new Date().toISOString(),
    marchandise: releves[0]?.commodity_name || null,
    comptoir: releves[0]?.terminal_name || null,
    joursGardes: gardes.length,
    releves: [...gardes, ...recents].sort((a, b) => a.date - b.date),
  };

  const sortie = reponse(corps, 200, 3600);
  ctx.waitUntil(cache.put(cle, sortie.clone()));
  return sortie;
}

/* --------------------------------------------------------
   LA VEILLE DU VERSE
   --------------------------------------------------------
   Le bot lisait l'API de DeveloperTracker, qui a cessé de
   moissonner fin octobre 2026 : plus une seule publication
   depuis, donc des salons muets pendant que RSI publiait
   tous les jours. On lit maintenant les sources officielles
   nous-mêmes, depuis le Worker. Cloudflare les joint sans
   peine, la réponse est mise en cache pour tout le monde,
   et le bot n'a plus qu'une adresse à interroger, la nôtre.

   Trois sources indépendantes : si l'une tombe, les autres
   passent quand même, et la réponse dit laquelle a échoué.
   -------------------------------------------------------- */

const VEILLE_CACHE_SECONDES = 600;
const UA_VEILLE = 'OrdreDuNeant (https://ordre-du-neant.fr, 1.0)';
const RSI_COMM_LINK = 'https://robertsspaceindustries.com/comm-link';
const FLUX_STATUT = 'https://status.robertsspaceindustries.com/index.xml';
/* @StarCitizen n'est pas la chaîne officielle : c'est un compte
   abandonné qui garde cinq vidéos de 2012 et ce joli pseudonyme.
   Celle de CIG vit sous @RobertsSpaceInd. On essaie les deux, et le
   flux vivant tranche. */
const CHAINES_YOUTUBE = [
  'https://www.youtube.com/@RobertsSpaceInd',
  'https://www.youtube.com/@StarCitizen',
];
/* Dernier recours : l'ancienne adresse de flux par nom d'utilisateur,
   qui ne demande aucun identifiant interne. */
const FLUX_YOUTUBE_NOM = 'https://www.youtube.com/feeds/videos.xml?user=RobertsSpaceInd';
/* Une chaîne tient ses vidéos longues et ses shorts dans deux listes
   automatiques, dérivées de son identifiant : UULF pour les unes,
   UUSH pour les autres. Les lire séparément donne les deux, là où le
   flux de la chaîne n'en montre qu'une quinzaine, tous formats
   mêlés. */
const FLUX_LISTE = 'https://www.youtube.com/feeds/videos.xml?playlist_id=';
const listeDe = (id, prefixe) => prefixe + id.slice(2);
const FLUX_YOUTUBE = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const VEILLE_MAX = 20;
/* Les notes de patch ne paraissent pas en Comm-Link : CIG les publie
   dans ce fil de Spectrum, et nulle part ailleurs. */
const SPECTRUM_FILS = 'https://robertsspaceindustries.com/api/spectrum/forum/channel/threads';
const SPECTRUM_PATCH = '190048';
const SPECTRUM_FIL = 'https://robertsspaceindustries.com/api/spectrum/forum/thread/nested';
/* Le corps des notes n'est lu que pour les plus récentes : le reste
   ne passera de toute façon pas la fenêtre de fraîcheur du bot. */
const SPECTRUM_CORPS = 5;

const patienter = (ms) => new Promise((r) => setTimeout(r, ms));

/* RSI refuse une visite de temps en temps, par 403, sans raison
   durable : la suivante repasse. Deux tentatives espacées suffisent
   à absorber la plupart de ces refus. */
async function texteDistant(adresse, secondes = 12, essais = 2, enTetes = {}) {
  let derniere;
  for (let i = 0; i < essais; i += 1) {
    try {
      const r = await fetch(adresse, {
        headers: {
          'User-Agent': UA_VEILLE,
          'Accept-Language': 'en',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...enTetes,
        },
        signal: AbortSignal.timeout(secondes * 1000),
      });
      if (!r.ok) throw new Error(new URL(adresse).hostname + ' ' + r.status);
      return await r.text();
    } catch (e) {
      derniere = e;
      if (i + 1 < essais) await patienter(2500);
    }
  }
  throw derniere;
}

/** Les entités et les blocs CDATA, rendus lisibles. */
function decoder(t) {
  return String(t ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/* Les balises deviennent des espaces, sinon « a<b>b</b> » se lirait
   « ab » ; reste à recoller la ponctuation, qui se retrouve sinon
   détachée du mot : « rétablie . ». */
const sansBalises = (h) => decoder(String(h ?? '').replace(/<[^>]+>/g, ' '))
  .replace(/\s+/g, ' ')
  .replace(/\s+([.,)\]…])/g, '$1')
  .trim();

/** Contenu de la première balise <nom> rencontrée. */
function entre(bloc, nom) {
  const m = new RegExp('<' + nom + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + nom + '>', 'i').exec(bloc);
  return m ? decoder(m[1]).trim() : '';
}

function dateSure(valeur) {
  const d = new Date(valeur);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/* ---- 1. Les Comm-Links de RSI ---- */

/* La page n'affiche aucune date absolue, seulement « 17 hours ago ».
   On la retraduit en instant : approximatif à l'heure près, mais il
   ne sert qu'à ordonner les articles et à écarter les vieux. */
const UNITES_AGE = {
  second: 1e3, minute: 60e3, hour: 3600e3,
  day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3, year: 365 * 86400e3,
};

function dateRelative(texte, maintenant = Date.now()) {
  const m = /(\d+|an?)\s*(second|minute|hour|day|week|month|year)s?\s*ago/i.exec(String(texte ?? ''));
  if (!m) return null;
  const n = /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
  const unite = UNITES_AGE[m[2].toLowerCase()];
  if (!unite) return null;
  return new Date(maintenant - n * unite).toISOString();
}

/* La page de liste n'offre aucun flux : on y relève les liens
   d'article, qui portent tous un numéro et un intitulé. Le
   numéro fait l'identité, l'intitulé sert de repli quand le
   texte du lien n'est pas exploitable. */
/* Le lien englobe l'image, le titre et la date affichée. On écarte
   la date, on prend l'élément de titre s'il existe, et on se rabat
   sur le texte entier quand la page change de forme. */
function titreDuLien(dedans) {
  const sansDate = String(dedans)
    .replace(/<time[\s\S]*?<\/time>/gi, ' ')
    .replace(/<([a-z]+)[^>]*class="[^"]*\bdate\b[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const cible = /<[^>]*class="[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\//i.exec(sansDate)
    || /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(sansDate);
  const texte = sansBalises(cible ? cible[1] : sansDate);
  return texte && texte.length <= 160 ? texte : '';
}

/* Les vignettes arrivent en chemin relatif ou en « // » : Discord
   veut une adresse entière pour afficher l'image. */
function absolue(lien) {
  if (!lien) return null;
  if (lien.startsWith('//')) return 'https:' + lien;
  if (lien.startsWith('/')) return 'https://robertsspaceindustries.com' + lien;
  return lien;
}

function lireCommLinks(html, maintenant = Date.now()) {
  const trouves = new Map();
  /* Chaque carte est un lien dont les attributs portent déjà le titre
     propre ; le corps de la carte donne l'image et l'âge affiché. On
     ne cherche pas la balise fermante, qui varie : on lit la fenêtre
     de HTML qui suit, jusqu'au lien suivant. */
  const motif = /<a\b([^>]*\bhref="(?:https:\/\/robertsspaceindustries\.com)?\/(?:[a-z]{2}\/)?comm-link\/([a-z0-9-]+)\/(\d+)-([^"?#]*)"[^>]*)>/gi;
  let m;
  while ((m = motif.exec(html)) !== null) {
    const [tout, attributs, categorie, numero, limace] = m;
    if (trouves.has(numero)) continue;

    const suivant = html.indexOf('comm-link/', m.index + tout.length);
    const fenetre = html.slice(m.index, suivant === -1 ? m.index + 4000 : Math.min(m.index + 4000, suivant));

    const parAttribut = decoder((/\btitle="([^"]*)"/i.exec(attributs) || [])[1] || '').trim();
    const parLimace = decoder(limace).replace(/-+/g, ' ').replace(/\s+/g, ' ').trim();
    const titre = parAttribut || titreDuLien(fenetre) || parLimace;

    const image = (/background-image\s*:\s*url\(['"]?([^'")]+)/i.exec(fenetre)
      || /<img[^>]+src="([^"]+)"/i.exec(fenetre) || [])[1] || null;

    const age = (/time_ago[\s\S]{0,300}?>([^<]*\bago\b[^<]*)</i.exec(fenetre) || [])[1] || null;
    const exacte = (/datetime="([^"]+)"/i.exec(fenetre) || [])[1] || null;
    const date = exacte ? dateSure(exacte) : dateRelative(age, maintenant);

    trouves.set(numero, {
      id: 'cl:' + numero,
      source: 'comm-link',
      categorie,
      titre: titre || 'Comm-Link ' + numero,
      url: 'https://robertsspaceindustries.com/comm-link/' + categorie + '/' + numero + '-' + limace,
      date,
      approchee: !exacte && !!date,
      numero: Number(numero),
      image: absolue(image),
      resume: '',
    });
  }
  /* Le numéro reste l'ordre sûr : il grandit à chaque publication. */
  return [...trouves.values()].sort((a, b) => b.numero - a.numero).slice(0, VEILLE_MAX);
}

/* La liste n'affiche qu'une dizaine d'articles par page. La seconde
   page double la moisson, et son absence n'est pas une raison de
   tout perdre : on la lit si elle vient. */
async function pagesCommLink() {
  const premiere = await texteDistant(RSI_COMM_LINK, 15);
  const seconde = await texteDistant(RSI_COMM_LINK + '?page=2', 12).catch(() => '');
  return premiere + '\n' + seconde;
}

/* ---- 2. L'état des serveurs ---- */

function lireRss(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map((m) => {
    const b = m[1];
    const url = entre(b, 'link');
    return {
      id: 'st:' + (entre(b, 'guid') || url || entre(b, 'title')).slice(-80),
      source: 'statut',
      titre: entre(b, 'title') || 'Incident',
      url,
      date: dateSure(entre(b, 'pubDate')),
      resume: sansBalises(entre(b, 'description')).slice(0, 600),
      image: null,
    };
  }).slice(0, VEILLE_MAX);
}

/* ---- 3. Les vidéos de la chaîne officielle ---- */

/* Le flux demande l'identifiant interne de la chaîne. On le
   relève sur sa page plutôt que de le figer ici : CIG peut
   changer de chaîne, pas nous de déploiement. */
/* YouTube sert parfois une page de consentement à la place de la
   chaîne, et la page cite d'autres chaînes que la sienne, dont celle
   de 2012 qui dort depuis la campagne Kickstarter. On relève donc
   tous les identifiants possibles, du plus sûr au plus douteux. */
const COOKIE_YOUTUBE = 'CONSENT=YES+cb; SOCS=CAI';

function idsPossibles(html) {
  const vus = [];
  const ajoute = (m) => { if (m && !vus.includes(m[1])) vus.push(m[1]); };
  ajoute(/<link[^>]+rel="canonical"[^>]+href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{20,})"/i.exec(html));
  ajoute(/"externalId"\s*:\s*"(UC[\w-]{20,})"/.exec(html));
  ajoute(/"channelId"\s*:\s*"(UC[\w-]{20,})"/.exec(html));
  ajoute(/"browseId"\s*:\s*"(UC[\w-]{20,})"/.exec(html));
  for (const m of String(html).matchAll(/channel\/(UC[\w-]{20,})/g)) {
    if (!vus.includes(m[1])) vus.push(m[1]);
  }
  return vus.slice(0, 5);
}

/* Garde-fou : une chaîne officielle publie toutes les semaines. Si
   la plus récente vidéo a des mois, c'est qu'on lit la mauvaise
   chaîne, et mieux vaut une panne visible qu'un silence poli. */
const MOIS_MORT = 120 * 86400e3;

function videosFraiches(entrees) {
  /* Un flux vide veut dire que ce n'est pas un flux : page de
     consentement, redirection, chaîne inconnue. Le dire plutôt que
     de rendre zéro vidéo comme si de rien n'était. */
  if (!entrees.length) throw new Error('flux vide, ce n\'est pas une chaîne');
  const dernier = entrees.reduce((max, e) => Math.max(max, Date.parse(e.date ?? 0) || 0), 0);
  if (dernier && Date.now() - dernier > MOIS_MORT) {
    throw new Error('chaîne muette depuis ' + new Date(dernier).toISOString().slice(0, 10) + ', mauvais identifiant');
  }
  return entrees;
}

/* On essaie les identifiants l'un après l'autre et on garde le
   premier dont le flux est vivant : la bonne chaîne se désigne
   ainsi toute seule, sans qu'on ait à la figer dans le code. */
/* Les deux listes de la chaîne, fusionnées sans doublon. Si elles
   se dérobent, le flux de la chaîne déjà lu fait l'affaire : mieux
   vaut quinze vidéos mêlées que rien du tout. */
async function videosEtShorts(id, chaine) {
  const lots = await Promise.all(['UULF', 'UUSH'].map((prefixe) => texteDistant(FLUX_LISTE + listeDe(id, prefixe), 12, 1)
    .then((xml) => lireAtom(xml).map((v) => ({ ...v, format: prefixe === 'UUSH' ? 'short' : 'video' })))
    .catch(() => [])));

  const tout = new Map();
  for (const v of [...lots.flat(), ...chaine]) if (v.id && !tout.has(v.id)) tout.set(v.id, v);
  const fusion = [...tout.values()].sort((a, b) => (Date.parse(b.date ?? 0) || 0) - (Date.parse(a.date ?? 0) || 0));
  return fusion.slice(0, VEILLE_MAX);
}

async function videosDeLaChaine() {
  const essais = [];

  for (const page of CHAINES_YOUTUBE) {
    let html;
    try {
      html = await texteDistant(page, 12, 1, { Cookie: COOKIE_YOUTUBE });
    } catch (e) {
      essais.push(`${page} : ${e.message}`);
      continue;
    }
    for (const id of idsPossibles(html)) {
      try {
        const chaine = videosFraiches(lireAtom(await texteDistant(FLUX_YOUTUBE + id, 12, 1)));
        return await videosEtShorts(id, chaine);
      } catch (e) {
        essais.push(`${id} : ${e.message}`);
      }
    }
  }

  /* Aucune page n'a donné de chaîne vivante : il reste le flux par
     nom d'utilisateur, hérité de l'ancien YouTube mais toujours servi. */
  try {
    return videosFraiches(lireAtom(await texteDistant(FLUX_YOUTUBE_NOM, 12, 1)));
  } catch (e) {
    essais.push(`flux par nom : ${e.message}`);
  }

  throw new Error('aucune chaîne vivante. ' + essais.join(' | '));
}

function lireAtom(xml) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map((m) => {
    const b = m[1];
    return {
      id: 'yt:' + (entre(b, 'yt:videoId') || entre(b, 'id')),
      source: 'video',
      titre: entre(b, 'title') || 'Vidéo',
      url: (/<link[^>]+rel="alternate"[^>]+href="([^"]+)"/i.exec(b) || [])[1] || '',
      date: dateSure(entre(b, 'published')),
      resume: sansBalises(entre(b, 'media:description')).slice(0, 600),
      image: (/<media:thumbnail[^>]+url="([^"]+)"/i.exec(b) || [])[1] || null,
    };
  }).slice(0, VEILLE_MAX);
}

/* ---- 4. Les notes de patch, sur Spectrum ---- */

/* CIG ne publie ses notes de version nulle part ailleurs : ni en
   Comm-Link, ni en flux. Le forum répond en POST, sans jeton, et
   rend un fil par build. Il n'y a pas d'adresse dans la réponse,
   on la reconstruit avec l'intitulé. */
/** Une page de fils du forum. */
async function pageSpectrum(page) {
  const r = await fetch(SPECTRUM_FILS, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': UA_VEILLE,
      Accept: 'application/json',
      Referer: 'https://robertsspaceindustries.com/spectrum/community/SC',
    },
    body: JSON.stringify({ channel_id: SPECTRUM_PATCH, page, sort: 'newest' }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('spectrum ' + r.status);

  const j = await r.json();
  const fils = j?.data?.threads;
  if (!Array.isArray(fils)) throw new Error('spectrum : ' + (j?.msg ?? 'réponse inattendue'));
  return fils;
}

async function lireSpectrum() {
  /* Le forum rend ses fils épinglés d'abord, et CIG épingle toutes
     ses notes de version. Une note fraîche, pas encore épinglée,
     se retrouve donc derrière vingt anciennes : on lit deux pages
     et on classe par date nous-mêmes au lieu de faire confiance à
     l'ordre d'arrivée. */
  const [une, deux] = await Promise.all([
    pageSpectrum(1),
    pageSpectrum(2).catch(() => []),
  ]);

  const vus = new Map();
  for (const f of [...une, ...deux]) if (f?.id && !vus.has(f.id)) vus.set(f.id, f);
  const fils = [...vus.values()];

  const notes = fils
    .filter((f) => f && f.id && f.subject)
    .map((f) => ({
      id: 'sp:' + f.id,
      source: 'spectrum',
      titre: decoder(String(f.subject)).trim(),
      url: 'https://robertsspaceindustries.com/spectrum/community/SC/forum/'
        + SPECTRUM_PATCH + '/thread/' + f.slug,
      date: f.time_created ? new Date(Number(f.time_created) * 1000).toISOString() : null,
      auteur: f.member?.displayname ?? null,
      resume: '',
      image: null,
      slug: f.slug,
    }))
    .sort((a, b) => (Date.parse(b.date ?? 0) || 0) - (Date.parse(a.date ?? 0) || 0))
    .slice(0, VEILLE_MAX);

  /* Le titre seul n'apprend rien : « Patch Notes 13371922 » ne dit
     pas ce qui change. On va chercher le corps des plus récentes,
     et un échec laisse simplement le résumé vide. */
  await Promise.all(notes.slice(0, SPECTRUM_CORPS).map(async (n) => {
    if (!n.slug) return;
    n.resume = await corpsDuFil(n.slug).catch(() => '');
  }));

  return notes;
}

/* Spectrum rend ses messages en blocs imbriqués dont la forme a
   déjà changé deux fois. Plutôt que de parier sur un chemin précis,
   on ramasse tout ce qui ressemble à du texte, où qu'il se trouve. */
function texteDeJson(valeur, recoltes = [], profondeur = 0) {
  if (profondeur > 12 || recoltes.length > 400) return recoltes;
  if (Array.isArray(valeur)) {
    for (const v of valeur) texteDeJson(v, recoltes, profondeur + 1);
    return recoltes;
  }
  if (valeur && typeof valeur === 'object') {
    for (const [cle, v] of Object.entries(valeur)) {
      if (typeof v === 'string' && /^(text|body|plaintext|content)$/i.test(cle) && v.trim()) {
        recoltes.push(v);
      } else {
        texteDeJson(v, recoltes, profondeur + 1);
      }
    }
  }
  return recoltes;
}

/* Les notes de patch sont longues et toujours bâties pareil : des
   titres de section, puis des listes. On garde les premières lignes
   utiles, en sautant les avertissements de testeur. */
const LIGNES_INUTILES = /^(testing focus|copy to ptu|server info|known issues? and|please use|feedback|technical)/i;

function resumerNotes(texte, limite = 900) {
  const lignes = String(texte)
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 2 && !LIGNES_INUTILES.test(l));

  const gardees = [];
  let total = 0;
  for (const l of lignes) {
    const propre = l.length > 180 ? l.slice(0, 177) + '...' : l;
    if (total + propre.length + 1 > limite) break;
    gardees.push(propre);
    total += propre.length + 1;
  }
  return gardees.join('\n');
}

/** Le corps d'un fil, réduit à ce qui tient dans un message. */
async function corpsDuFil(slug) {
  const r = await fetch(SPECTRUM_FIL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': UA_VEILLE,
      Accept: 'application/json',
      Referer: 'https://robertsspaceindustries.com/spectrum/community/SC',
    },
    body: JSON.stringify({ slug, sort: 'oldest', page: 1 }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('spectrum fil ' + r.status);
  const j = await r.json();
  const brut = texteDeJson(j).join('\n');
  return resumerNotes(sansBalises(brut.replace(/<\/(p|li|div|h\d)>/gi, '\n')));
}

/* ---- Le tri entre les deux salons ---- */

/* Ce qui décrit une version va dans les notes, le reste dans
   le bulletin. L'état des serveurs est opérationnel lui aussi. */
const MOTS_NOTES = /patch\s*notes?|hotfix|\balpha\s*\d|\b\d+\.\d+\.\d+|\bptu\b|live\s*release/i;
const canalDe = (p) => (p.source === 'statut' || p.source === 'spectrum' || MOTS_NOTES.test(p.titre) ? 'notes' : 'bulletin');

/* ---- Le repli sur la dernière bonne copie ---- */

/* Un refus passager ne doit pas faire disparaître les nouvelles :
   chaque relevé réussi est gardé, et quand la source se dérobe on
   ressert la dernière copie en le disant. Le salon garde ce qu'il
   avait, et personne n'est réveillé pour un 403 d'une minute.

   L'espace KV est celui de l'histoire des prix : une seule réserve
   pour le site, des clés préfixées pour ne pas se marcher dessus. */
const VEILLE_REPLI_HEURES = 24;

async function avecRepli(env, nom, tache) {
  const cle = 'veille:' + nom;
  try {
    const valeur = await tache();
    /* Une liste vide ne remplace pas la réserve ; un objet, lui, vaut
       d'être gardé dès qu'il existe. */
    const utile = Array.isArray(valeur) ? valeur.length > 0 : !!valeur;
    if (env.MARCHE_HISTOIRE && utile) {
      await env.MARCHE_HISTOIRE.put(
        cle,
        JSON.stringify({ date: new Date().toISOString(), valeur }),
        { expirationTtl: 7 * 86400 },
      ).catch(() => {});
    }
    return { etat: { ok: true, n: Array.isArray(valeur) ? valeur.length : 1 }, valeur };
  } catch (e) {
    const erreur = String(e?.message ?? e);
    const brut = env.MARCHE_HISTOIRE ? await env.MARCHE_HISTOIRE.get(cle).catch(() => null) : null;
    if (brut) {
      const garde = JSON.parse(brut);
      const heures = (Date.now() - Date.parse(garde.date)) / 3600e3;
      if (heures <= VEILLE_REPLI_HEURES) {
        return {
          etat: {
            ok: true,
            n: Array.isArray(garde.valeur) ? garde.valeur.length : 1,
            repli: true, depuis: garde.date, erreur,
          },
          valeur: garde.valeur,
        };
      }
    }
    /* Plus de copie, ou trop vieille : là, c'est une vraie panne. */
    return { etat: { ok: false, erreur }, valeur: null };
  }
}

async function servirVeille(request, env, ctx) {
  const url = new URL(request.url);
  const cache = caches.default;
  const cle = new Request(url.origin + '/api/veille', { method: 'GET' });

  /* Mise au point : /api/veille?brut=youtube dit quelles chaînes la
     page désigne et ce que chaque flux contient. */
  if (url.searchParams.get('brut') === 'youtube') {
    const lignes = [];
    try {
      for (const page of CHAINES_YOUTUBE) {
        const html = await texteDistant(page, 12, 1, { Cookie: COOKIE_YOUTUBE });
        lignes.push(`${page} : ${html.length} octets, titre « ${(/<title>([^<]*)<\/title>/i.exec(html) || [])[1]} »`);
        const ids = idsPossibles(html);
        lignes.push('  candidats : ' + (ids.join(', ') || 'aucun'));
        for (const id of ids) {
          try {
            const v = lireAtom(await texteDistant(FLUX_YOUTUBE + id, 12, 1));
            lignes.push(`  ${id} : ${v.length} vidéo(s), la plus récente « ${v[0]?.titre} » du ${v[0]?.date}`);
          } catch (e) {
            lignes.push(`  ${id} : ${e.message}`);
          }
        }
      }
      try {
        const v = lireAtom(await texteDistant(FLUX_YOUTUBE_NOM, 12, 1));
        lignes.push(`flux par nom : ${v.length} vidéo(s), la plus récente « ${v[0]?.titre} » du ${v[0]?.date}`);
      } catch (e) {
        lignes.push(`flux par nom : ${e.message}`);
      }
      const idSonde = (/UC[\w-]{20,}/.exec(lignes.join(' ')) || [])[0];
      if (idSonde) {
        for (const prefixe of ['UULF', 'UUSH']) {
          try {
            const v = lireAtom(await texteDistant(FLUX_LISTE + listeDe(idSonde, prefixe), 12, 1));
            lignes.push(`liste ${prefixe} : ${v.length} entrée(s), la plus récente « ${v[0]?.titre} » du ${v[0]?.date}`);
          } catch (e) {
            lignes.push(`liste ${prefixe} : ${e.message}`);
          }
        }
      }
    } catch (e) {
      lignes.push('ECHEC : ' + e.message);
    }
    return new Response(lignes.join('\n'), {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  /* Mise au point : /api/veille?brut=fil rend le corps du fil le plus
     récent, tel que Spectrum le donne et tel que je le résume. */
  if (url.searchParams.get('brut') === 'fil') {
    const lignes = [];
    try {
      const notes = await lireSpectrum();
      const n = notes[0];
      lignes.push(`fil : ${n?.titre}`, `slug : ${n?.slug}`, '', '--- résumé retenu ---', n?.resume || '(vide)');
      const r = await fetch(SPECTRUM_FIL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': UA_VEILLE,
          Accept: 'application/json',
          Referer: 'https://robertsspaceindustries.com/spectrum/community/SC',
        },
        body: JSON.stringify({ slug: n?.slug, sort: 'oldest', page: 1 }),
        signal: AbortSignal.timeout(15000),
      });
      lignes.push('', `--- réponse brute (statut ${r.status}) ---`, (await r.text()).slice(0, 20000));
    } catch (e) {
      lignes.push('ECHEC : ' + e.message);
    }
    return new Response(lignes.join('\n'), {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  /* Mise au point : /api/veille?brut=spectrum rend la réponse de
     l'API des forums telle quelle. Les notes de patch de CIG sont
     publiées là et nulle part ailleurs ; il faut en connaître la
     forme exacte avant d'écrire le relevé. */
  if (url.searchParams.get('brut') === 'spectrum') {
    const r = await fetch(SPECTRUM_FILS, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': UA_VEILLE,
        Accept: 'application/json',
        Referer: 'https://robertsspaceindustries.com/spectrum/community/SC',
      },
      body: JSON.stringify({ channel_id: SPECTRUM_PATCH, page: 1, sort: 'newest' }),
      signal: AbortSignal.timeout(15000),
    }).catch((e) => null);
    const texte = r ? await r.text().catch(() => '') : 'ECHEC DE LA REQUETE';
    return new Response(`statut ${r ? r.status : 0}\n\n` + texte.slice(0, 30000), {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  /* Mise au point : /api/veille?brut=1 rend la page de RSI telle
     qu'elle arrive, pour écrire le relevé sans rien deviner. */
  if (url.searchParams.get('brut') === '1') {
    const html = await texteDistant(RSI_COMM_LINK, 15).catch((e) => 'ERREUR ' + e.message);
    return new Response(html.slice(0, 40000), {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const garde = await cache.match(cle);
  if (garde) return garde;

  const [commlink, spectrum, statut, video] = await Promise.all([
    avecRepli(env, 'commlink', () => pagesCommLink().then((h) => lireCommLinks(h))),
    avecRepli(env, 'spectrum', () => lireSpectrum()),
    avecRepli(env, 'statut', () => texteDistant(FLUX_STATUT, 12).then(lireRss)),
    /* Clé de réserve neuve : l'ancienne garde encore les cinq
       vidéos de 2012, qu'il ne faut surtout pas resservir. */
    avecRepli(env, 'videos', () => videosDeLaChaine()),
  ]);

  const etat = {};
  const publications = [];
  [['commlink', commlink], ['spectrum', spectrum], ['statut', statut], ['video', video]].forEach(([nom, r]) => {
    etat[nom] = r.etat;
    /* Une source en panne rend « rien », et non une liste vide. */
    publications.push(...(r.valeur ?? []));
  });

  /* Les trois sources muettes, c'est une panne : on le dit avec
     un code d'erreur pour que le bot alerte au lieu de se taire. */
  if (!publications.length) {
    return reponse({ erreur: 'veille', sources: etat }, 502, 60);
  }

  const corps = {
    maj: new Date().toISOString(),
    sources: etat,
    publications: publications
      .map((p) => ({ ...p, canal: canalDe(p) }))
      .sort((a, b) => (Date.parse(b.date ?? 0) || 0) - (Date.parse(a.date ?? 0) || 0)),
  };

  /* Une réponse bâtie sur une copie de secours se garde moins
     longtemps : on veut retenter la vraie source assez vite. */
  const replie = Object.values(etat).some((e) => e.repli);
  const sortie = reponse(corps, 200, replie ? 120 : VEILLE_CACHE_SECONDES);
  ctx.waitUntil(cache.put(cle, sortie.clone()));
  return sortie;
}
