'use strict';

// Liste de mots maison, faciles à dessiner, sans marques ni personnages protégés.
const THEMES = {
  animaux: [
    'chat', 'chien', 'lapin', 'souris', 'cheval', 'vache', 'cochon', 'mouton', 'poule', 'canard',
    'lion', 'tigre', 'girafe', 'éléphant', 'zèbre', 'singe', 'ours', 'loup', 'renard', 'hibou',
    'pingouin', 'requin', 'baleine', 'dauphin', 'poisson', 'pieuvre', 'crabe', 'tortue', 'serpent', 'crocodile',
    'grenouille', 'escargot', 'papillon', 'abeille', 'araignée', 'fourmi', 'coccinelle', 'chameau', 'kangourou', 'coq',
    'hérisson', 'écureuil', 'chauve-souris', 'perroquet', 'flamant rose', 'paon', 'méduse', 'hippopotame', 'rhinocéros', 'licorne',
  ],
  nourriture: [
    'pomme', 'banane', 'fraise', 'cerise', 'ananas', 'pastèque', 'citron', 'raisin', 'carotte', 'tomate',
    'champignon', 'brocoli', 'pain', 'baguette', 'croissant', 'fromage', 'pizza', 'hamburger', 'frites', 'sandwich',
    'gâteau', 'glace', 'bonbon', 'sucette', 'chocolat', 'crêpe', 'oeuf', 'saucisse', 'spaghetti', 'sushi',
    'popcorn', 'donut', 'café', 'thé', 'couscous', 'olive', 'datte', 'piment', 'citrouille', 'maïs',
  ],
  maison: [
    'maison', 'porte', 'fenêtre', 'clé', 'lit', 'chaise', 'table', 'canapé', 'lampe', 'bougie',
    'horloge', 'réveil', 'miroir', 'douche', 'baignoire', 'toilettes', 'brosse à dents', 'savon', 'parapluie', 'ciseaux',
    'marteau', 'tournevis', 'échelle', 'balai', 'aspirateur', 'frigo', 'four', 'casserole', 'fourchette', 'cuillère',
    'couteau', 'assiette', 'verre', 'tasse', 'théière', 'télévision', 'téléphone', 'ordinateur', 'clavier', 'télécommande',
    'ampoule', 'prise électrique', 'escalier', 'cheminée', 'boîte aux lettres', 'poubelle', 'cadenas', 'valise', 'sac à dos', 'oreiller',
  ],
  vêtements: [
    'chapeau', 'casquette', 'lunettes', 'écharpe', 'gant', 'chaussette', 'chaussure', 'botte', 'robe', 'pantalon',
    'chemise', 'cravate', 'noeud papillon', 'pyjama', 'maillot de bain', 'couronne', 'bague', 'collier', 'montre', 'ceinture',
  ],
  nature: [
    'soleil', 'lune', 'étoile', 'nuage', 'pluie', 'neige', 'éclair', 'arc-en-ciel', 'tornade', 'volcan',
    'montagne', 'plage', 'île', 'désert', 'cactus', 'palmier', 'arbre', 'fleur', 'rose', 'tournesol',
    'feuille', 'champignon vénéneux', 'rivière', 'cascade', 'vague', 'grotte', 'forêt', 'herbe', 'pierre', 'feu',
    'planète', 'comète', 'fusée', 'astronaute', 'extraterrestre', 'soucoupe volante', 'bonhomme de neige', 'igloo', 'oasis', 'dune',
  ],
  transports: [
    'voiture', 'vélo', 'moto', 'trottinette', 'bus', 'camion', 'train', 'métro', 'avion', 'hélicoptère',
    'bateau', 'voilier', 'sous-marin', 'tracteur', 'ambulance', 'camion de pompiers', 'taxi', 'montgolfière', 'skateboard', 'feu rouge',
    'parachute', 'ancre', 'roue', 'volant', 'pneu',
  ],
  lieux: [
    'château', 'pyramide', 'tour eiffel', 'phare', 'pont', 'église', 'mosquée', 'école', 'hôpital', 'prison',
    'cinéma', 'musée', 'zoo', 'cirque', 'ferme', 'moulin', 'tente', 'cabane', 'gratte-ciel', 'stade',
    'piscine', 'aéroport', 'gare', 'boulangerie', 'marché', 'parc', 'manège', 'grande roue', 'labyrinthe', 'cimetière',
  ],
  métiers: [
    'pompier', 'policier', 'médecin', 'infirmière', 'dentiste', 'cuisinier', 'boulanger', 'pilote', 'pirate', 'chevalier',
    'sorcière', 'magicien', 'clown', 'fantôme', 'vampire', 'robot', 'zombie', 'momie', 'sirène', 'dragon',
    'facteur', 'peintre', 'musicien', 'danseuse', 'footballeur', 'boxeur', 'détective', 'jardinier', 'pêcheur', 'mariée',
  ],
  objets: [
    'ballon', 'balle de tennis', 'raquette', 'but', 'trophée', 'médaille', 'guitare', 'piano', 'violon', 'tambour',
    'trompette', 'micro', 'casque', 'appareil photo', 'livre', 'crayon', 'stylo', 'gomme', 'règle', 'cartable',
    'ballon de baudruche', 'cerf-volant', 'toupie', 'poupée', 'peluche', 'dé', 'carte à jouer', 'puzzle', 'cadeau', 'sapin de noël',
    'bougie d\'anniversaire', 'masque', 'épée', 'bouclier', 'arc', 'flèche', 'boussole', 'carte au trésor', 'coffre', 'loupe',
    'aimant', 'pile', 'batterie', 'drapeau', 'enveloppe', 'timbre', 'journal', 'calendrier', 'sablier', 'balance',
  ],
  corps: [
    'oeil', 'nez', 'bouche', 'oreille', 'main', 'pied', 'dent', 'cheveux', 'moustache', 'barbe',
    'squelette', 'coeur', 'cerveau', 'muscle', 'empreinte', 'sourire', 'larme', 'bisou', 'ronfler', 'éternuer',
  ],
  actions: [
    'dormir', 'nager', 'courir', 'sauter', 'danser', 'chanter', 'pleurer', 'rire', 'manger', 'boire',
    'lire', 'écrire', 'pêcher', 'cuisiner', 'conduire', 'voler', 'tomber', 'glisser', 'applaudir', 'dessiner',
  ],
};

const WORDS = [...new Set(Object.values(THEMES).flat())];

module.exports = { WORDS, THEMES };
