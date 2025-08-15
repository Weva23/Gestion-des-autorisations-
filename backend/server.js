// =================== IMPORTS & CONFIG ===================
const express = require('express');
const app = express();
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET || 'votre_cle_secrete';
const dbConfig = {
  host: 'localhost',
  user: 'root',
  password: '',
  database: 'ag343_022025mmi'
};

app.use(cors({ origin: 'http://localhost:3000', credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use('/assets', express.static(path.join(__dirname, 'assets')));

// =================== SMTP CONFIG ===================
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: process.env.SMTP_PORT,
  secure: true,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  }
});

// =================== MIDDLEWARES AUTH ===================
function authRole(allowedRoles) {
  return async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader) return res.status(401).json({ error: 'Token manquant' });
    const token = authHeader.split(' ')[1];
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      if (!allowedRoles.includes(payload.role_id)) {
        return res.status(403).json({ error: 'Accès refusé' });
      }
      req.user = payload;
      next();
    } catch {
      return res.status(401).json({ error: 'Token invalide ou expiré' });
    }
  };
}
const adminAuth = (roleId = 1) => authRole([roleId]);
const authSecretaire = authRole([2]);
const authSecretaireGeneral = authRole([3]);
const authDDPI = authRole([5]);
const authDGI = authRole([6]);
const authCommission = authRole([7,8]);
const authMinistre = authRole([9]);


// =================== MULTER SETUP ===================
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const ref = req.reference || 'temp';
    const dir = path.join(__dirname, 'uploads', ref);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + '-' + file.originalname);
  }
});
const upload = multer({ storage });

// =================== UTILS ===================
// === UTILITAIRES ===
function mailActivationHTML({ nom, prenom, activationLink }) {
  return `
  <div style="font-family: 'Segoe UI', Arial, sans-serif; background: #f8fafb; padding:0; margin:0;">
    <div style="max-width:540px;margin:32px auto;background:#fff;border-radius:14px;box-shadow:0 4px 24px #1e6a8e22;overflow:hidden;border:1.5px solid #e3e3e3;">
      <div style="background:linear-gradient(90deg,#7fa22b11 0%,#1e6a8e11 100%);text-align:center;">
        <img src="https://ppl-ai-file-upload.s3.amazonaws.com/web/direct-files/attachments/62367925/2d3b2c5e-0b0f-4b4b-9e53-5e5f2b7f6f1d/banniere_mmi.jpg" alt="Ministère des Mines et de l'Industrie" style="width:100%;max-width:540px;display:block;margin:0 auto;">
      </div>
      <div style="padding:28px 28px 22px 28px;">
        <div style="color:#1e6a8e;font-size:1.25rem;font-weight:800;margin-bottom:18px;text-align:center;">
          Bienvenue sur la plateforme du Ministère des Mines et de l’Industrie
        </div>
        <p>Bonjour <b>${prenom} ${nom}</b>,<br><br>
        Merci pour votre inscription.<br>
        Pour activer votre compte et accéder à tous les services en ligne, veuillez cliquer sur le bouton ci-dessous :</p>
        <div style="text-align:center;">
          <a href="${activationLink}" style="display:inline-block;margin:22px auto 0 auto;background:linear-gradient(90deg,#1e6a8e 60%,#7fa22b 100%);color:#fff;font-weight:700;font-size:1.13rem;padding:14px 38px;border-radius:8px;text-decoration:none;box-shadow:0 2px 12px #1e6a8e22;">Activer mon compte</a>
        </div>
        <div style="border-top:1px solid #e3e3e3;margin:32px 0 18px 0;"></div>
        <p>
          Si le bouton ne fonctionne pas, copiez et collez ce lien dans votre navigateur :<br>
          <a href="${activationLink}">${activationLink}</a>
        </p>
        <div style="margin-top:30px;font-size:0.97rem;color:#888;text-align:center;padding-bottom:18px;">
          <b>Ministère des Mines et de l’Industrie</b><br>
          Direction Générale de l’Industrie<br>
          <span style="color:#7fa22b;">République Islamique de Mauritanie</span>
        </div>
      </div>
    </div>
  </div>
  `;
}

async function enregistrerSuivi(conn, demandeId, utilisateurId, action, message, statutPrecedent, nouveauStatut, donneesSupplementaires = null) {
  await conn.execute(
    `INSERT INTO suivi_demandes (demande_id, utilisateur_id, action, message, statut_precedent, nouveau_statut, donnees_supplementaires)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [demandeId, utilisateurId, action, message, statutPrecedent, nouveauStatut, donneesSupplementaires ? JSON.stringify(donneesSupplementaires) : null]
  );
}
// === Génération PDF accusé de réception (Personnalisé) ===
async function generateAccusePDF(demande, user) {
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  const uploadsDir = path.join(__dirname, 'uploads', 'accuses');
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

  const fileName = `${demande.reference}_accuse.pdf`;
  const filePath = path.join(uploadsDir, fileName);

  // QR Code
  const qrData = await QRCode.toDataURL(
    `Référence: ${demande.reference}\nNom: ${user.nom} ${user.prenom}\nDate: ${new Date().toLocaleDateString()}`
  );

  doc.pipe(fs.createWriteStream(filePath));

  // Logo (mets ton logo dans /backend/assets/logo_mmi.png)
  const logoPath = path.join(__dirname, 'assets', 'logo_mmi.png');
  if (fs.existsSync(logoPath)) {
    doc.image(logoPath, doc.page.width / 2 - 40, 20, { width: 80 });
  }

  doc.moveDown(3);
  doc.fontSize(16).fillColor('#1e6a8e').font('Helvetica-Bold')
    .text("MINISTÈRE DES MINES ET DE L'INDUSTRIE", { align: 'center' });
  doc.fontSize(13).fillColor('#1e6a8e').font('Helvetica')
    .text("وزارة المعـادن والصناعـة", { align: 'center' });
  doc.moveDown(0.5);
  doc.fontSize(13).fillColor('#444').font('Helvetica-Bold')
    .text("Direction Générale de l'Industrie", { align: 'center' });
  doc.fontSize(12).fillColor('#444').font('Helvetica')
    .text("المديرية العامة للصناعة", { align: 'center' });
  doc.moveDown(1);
  doc.fontSize(11).fillColor('#7fa22b').font('Helvetica-Bold')
    .text("MMIAPP", { align: 'center' });
  doc.fontSize(11).fillColor('#1e6a8e').font('Helvetica')
    .text("Plateforme de Gestion des Demandes", { align: 'center' });
  doc.fontSize(10).fillColor('#1e6a8e').font('Helvetica')
    .text("منصة إدارة الطلبات", { align: 'center' });
  doc.moveDown(1);
  doc.fontSize(11).fillColor('#444').font('Helvetica')
    .text("Système Intégré de Suivi et Traitement des Demandes Industrielles et Accusé de Réception", { align: 'center' });
  doc.moveDown(2);

  doc.fontSize(13).fillColor('#1e6a8e').font('Helvetica-Bold')
    .text("Accusé de Réception de Demande", { align: 'center', underline: true });
  doc.moveDown(1);

  doc.fontSize(12).fillColor('#222').font('Helvetica')
    .text(`Nom : ${user.nom} ${user.prenom}`)
    .text(`Référence : ${demande.reference}`)
    .text(`Date : ${new Date().toLocaleDateString()}`)
    .moveDown();

  doc.fontSize(12).fillColor('#222').font('Helvetica')
    .text("Votre demande a bien été reçue par le Ministère des Mines et de l'Industrie.", { align: 'left' })
    .moveDown(2);

  doc.image(qrData, doc.page.width - 140, doc.y, { width: 100, align: 'right' });

  doc.moveDown(5);
  doc.fontSize(10).fillColor('#888').font('Helvetica')
    .text("Ce document est généré automatiquement par la plateforme MMIAPP.", { align: 'center' });

  doc.end();
  await new Promise(resolve => doc.on('finish', resolve));
  return path.join('accuses', fileName);
}


// =================== ROUTES UTILISATEURS ===================
// ... (inscription, activation, login, forgot/reset password, mes-demandes, etc. )


// Inscription avec activation email
app.post('/api/inscription', async (req, res) => {
  const { nom, prenom, email, mot_de_passe, siren, nif, telephone, adresse } = req.body;
  if (!nom || !prenom || !email || !mot_de_passe) {
    return res.status(400).json({ error: "Tous les champs obligatoires doivent être remplis." });
  }
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [exists] = await conn.execute('SELECT id FROM utilisateurs WHERE email = ?', [email]);
    if (exists.length > 0) {
      await conn.end();
      return res.status(400).json({ error: "Cet email est déjà utilisé." });
    }
    const hash = await bcrypt.hash(mot_de_passe, 10);
    const activationToken = crypto.randomBytes(32).toString('hex');
    await conn.execute(
      `INSERT INTO utilisateurs (nom, prenom, email, mot_de_passe, siren, nif, telephone, adresse, role_id, statut, email_verifie, activation_token, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 10, 'EN_ATTENTE', 0, ?, NOW())`,
      [nom, prenom, email, hash, siren, nif, telephone, adresse, activationToken]
    );
    await conn.end();

    const activationLink = `http://localhost:3000/activation/${activationToken}`;
    await transporter.sendMail({
      from: '"Ministère des Mines et de l’Industrie" <oumar.parhe-sow@richat-partners.com>',
      to: email,
      subject: "Activation de votre compte - Ministère des Mines et de l’Industrie",
      html: mailActivationHTML({ nom, prenom, activationLink })
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});

// Activation compte
app.get('/api/activation/:token', async (req, res) => {
  const { token } = req.params;
  const conn = await mysql.createConnection(dbConfig);
  const [rows] = await conn.execute('SELECT id FROM utilisateurs WHERE activation_token = ?', [token]);
  if (rows.length === 0) {
    await conn.end();
    return res.status(400).json({ error: "Lien d'activation invalide ou expiré." });
  }
  await conn.execute('UPDATE utilisateurs SET statut="ACTIF", email_verifie=1, activation_token=NULL WHERE id=?', [rows[0].id]);
  await conn.end();
  res.json({ success: true, message: "Votre compte est maintenant activé." });
});
app.use(express.json());
// Connexion demandeur
app.post('/api/login', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  if (!email || !mot_de_passe) {
    return res.status(400).json({ error: "Email et mot de passe requis." });
  }
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute('SELECT * FROM utilisateurs WHERE email = ?', [email]);
    await conn.end();
    if (rows.length === 0) {
      return res.status(401).json({ error: "Identifiants incorrects." });
    }
    const user = rows[0];
    if (!(await bcrypt.compare(mot_de_passe, user.mot_de_passe))) {
      return res.status(401).json({ error: "Identifiants incorrects." });
    }
    if (user.statut !== 'ACTIF' || user.email_verifie !== 1) {
      return res.status(403).json({ error: "Veuillez activer votre compte via l'email reçu." });
    }
    const token = jwt.sign(
      { id: user.id, email: user.email, nom: user.nom, prenom: user.prenom, role_id: user.role_id },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    const userToSend = {
      id: user.id,
      nom: user.nom,
      prenom: user.prenom,
      email: user.email,
      role_id: user.role_id,
      siren: user.siren,
      nif: user.nif,
      telephone: user.telephone,
      adresse: user.adresse,
      statut: user.statut,
      email_verifie: user.email_verifie,
      derniere_connexion: user.derniere_connexion,
      created_at: user.created_at,
      updated_at: user.updated_at
    };
    res.json({ token, user: userToSend });
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});

// Mot de passe oublié
app.post('/api/forgot-password', async (req, res) => {
  const { email } = req.body;
  const conn = await mysql.createConnection(dbConfig);
  const [utilisateurs] = await conn.execute('SELECT id, nom, prenom FROM utilisateurs WHERE email=?', [email]);
  if (utilisateurs.length === 0) {
    await conn.end();
    return res.status(200).json({ success: true }); // Ne jamais révéler si l'email existe ou non
  }
  const resetToken = crypto.randomBytes(32).toString('hex');
  await conn.execute('UPDATE utilisateurs SET reset_token=?, reset_token_expire=DATE_ADD(NOW(), INTERVAL 1 HOUR) WHERE id=?', [resetToken, utilisateurs[0].id]);
  await conn.end();

  const resetLink = `http://localhost:3000/reset-password/${resetToken}`;
  await transporter.sendMail({
    from: '"Ministère des Mines et de l’Industrie" <oumar.parhe-sow@richat-partners.com>',
    to: email,
    subject: "Réinitialisation de votre mot de passe",
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif;">
        <h2 style="color:#1e6a8e;">Réinitialisation de votre mot de passe</h2>
        <p>Bonjour <b>${utilisateurs[0].prenom} ${utilisateurs[0].nom}</b>,<br>
        Pour réinitialiser votre mot de passe, cliquez sur le bouton ci-dessous :</p>
        <a href="${resetLink}" style="display:inline-block;background:#1e6a8e;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:700;margin:18px 0;">Réinitialiser mon mot de passe</a>
        <p>Ce lien expirera dans 1 heure.<br>
        Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.</p>
      </div>
    `
  });

  res.json({ success: true });
});

// Réinitialisation mot de passe
app.post('/api/reset-password/:token', async (req, res) => {
  const { token } = req.params;
  const { nouveau_mot_de_passe } = req.body;
  const conn = await mysql.createConnection(dbConfig);
  const [utilisateurs] = await conn.execute(
    'SELECT id FROM utilisateurs WHERE reset_token=? AND reset_token_expire > NOW()', [token]
  );
  if (utilisateurs.length === 0) {
    await conn.end();
    return res.status(400).json({ error: "Lien invalide ou expiré" });
  }
  const hash = await bcrypt.hash(nouveau_mot_de_passe, 10);
  await conn.execute(
    'UPDATE utilisateurs SET mot_de_passe=?, reset_token=NULL, reset_token_expire=NULL WHERE id=?',
    [hash, utilisateurs[0].id]
  );
  await conn.end();
  res.json({ success: true });
});

// Liste des demandes du demandeur
app.get('/api/mes-demandes', async (req, res) => {
  const user_id = req.query.user_id;
  if (!user_id) return res.status(400).json({ error: "user_id requis" });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, d.type, d.created_at, d.statut, d.fichiers, d.fichier_accuse, d.lien_autorisation, d.motif_rejet
       FROM demandes d
       WHERE d.utilisateur_id = ?
       ORDER BY d.created_at DESC`,
      [user_id]
    );
    await conn.end();
    const demandes = rows.map(d => ({
      ...d,
      fichiers: d.fichiers ? JSON.parse(d.fichiers) : null
    }));
    res.json(demandes);
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});
const generateReferenceMiddleware = async (req, res, next) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const date = new Date().toISOString().slice(0,10).replace(/-/g,'');
    const [[{ seq }]] = await conn.execute(
      'SELECT COUNT(*)+1 AS seq FROM demandes WHERE DATE(created_at) = CURDATE()'
    );
    req.reference = `${date}-${String(seq).padStart(4,'0')}`;
    await conn.end();
    next();
  } catch (err) {
    res.status(500).json({ error: "Erreur lors de la génération de la référence : " + err.message });
  }
};

// =================== ROUTES DEMANDES ===================
// =================== Nouvelle demande ===================
// =================== Nouvelle demande ===================
app.post('/api/nouvelle-demande', generateReferenceMiddleware, upload.any(), async (req, res) => {
  try {
    const { typeDemande, utilisateur_id, ...fields } = req.body || {};
    if (!typeDemande || !utilisateur_id) {
      return res.status(400).json({ error: "Champs obligatoires manquants." });
    }
    const conn = await mysql.createConnection(dbConfig);

    // Exception : la boulangerie peut faire plusieurs demandes
    if (typeDemande !== "boulangerie") {
      const [existing] = await conn.execute(
        'SELECT id FROM demandes WHERE utilisateur_id = ? AND type = ? AND statut NOT IN ("CLOTUREE", "REJETEE")',
        [utilisateur_id, typeDemande]
      );
      if (existing.length > 0) {
        await conn.end();
        return res.status(400).json({ error: "Vous avez déjà une demande en cours pour ce type." });
      }
    }
    const reference = req.reference;
    const files = {};
    if (req.files && req.files.length > 0) {
      req.files.forEach(f => { files[f.fieldname] = path.join(reference, f.filename); });
    }

    // Insertion initiale avec statut DEPOSEE
    const [result] = await conn.execute(
      `INSERT INTO demandes (utilisateur_id, type, statut, reference, donnees, fichiers, created_at)
       VALUES (?, ?, 'DEPOSEE', ?, ?, ?, NOW())`,
      [
        utilisateur_id,
        typeDemande,
        reference,
        JSON.stringify(fields),
        JSON.stringify(files)
      ]
    );
    const demandeId = result.insertId;

    // Notification pour le secrétariat central (optionnel)
    await conn.execute(
      'INSERT INTO notifications (utilisateur_id, type, message, lu, created_at) VALUES (?, "NOUVELLE_DEMANDE", ?, 0, NOW())',
      [utilisateur_id, `Une nouvelle demande a été déposée : ${reference}`]
    );

    await conn.end();
    res.json({ success: "Demande enregistrée !", reference });
  } catch (err) {
    console.error("Erreur /api/nouvelle-demande :", err);
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});
//======================SuperAdmin====================================
// Connexion SuperAdmin
app.post('/api/admin-login', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  if (!email || !mot_de_passe) {
    return res.status(400).json({ error: "Email et mot de passe requis." });
  }
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute('SELECT * FROM utilisateurs WHERE email = ?', [email]);
    await conn.end();
    if (rows.length === 0) {
      return res.status(401).json({ error: "Identifiants incorrects." });
    }
    const user = rows[0];
    if (!(await bcrypt.compare(mot_de_passe, user.mot_de_passe))) {
      return res.status(401).json({ error: "Identifiants incorrects." });
    }
    if (user.role_id !== 1) {
      return res.status(403).json({ error: "Accès réservé au SuperAdmin." });
    }
    const token = jwt.sign(
      { id: user.id, email: user.email, nom: user.nom, prenom: user.prenom, role_id: user.role_id },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    const userToSend = {
      id: user.id,
      nom: user.nom,
      prenom: user.prenom,
      email: user.email,
      role_id: user.role_id,
      statut: user.statut,
      created_at: user.created_at,
      updated_at: user.updated_at
    };
    res.json({ token, user: userToSend });
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});

// Liste des utilisateurs + stats (SuperAdmin)
app.get('/api/admin/users', adminAuth(1), async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [users] = await conn.execute('SELECT id, nom, prenom, email, role_id, statut FROM utilisateurs');
    // Statistiques
    const total = users.length;
    const actifs = users.filter(u => u.statut === 'ACTIF').length;
    const roles = {};
    users.forEach(u => {
      let roleLabel = '';
      switch (u.role_id) {
        case 1: roleLabel = 'SuperAdmin'; break;
        case 2: roleLabel = 'Secrétariat Central'; break;
        case 3: roleLabel = 'Secrétariat Général'; break;
        case 4: roleLabel = 'Chef de Service'; break;
        case 5: roleLabel = 'DDPI'; break;
        case 6: roleLabel = 'DGI'; break;
        case 7: roleLabel = 'Commission'; break;
        case 8: roleLabel = 'Comité'; break;
        case 9: roleLabel = 'MMI'; break;
        case 10: roleLabel = 'Demandeur'; break;
        default: roleLabel = 'Autre';
      }
      u.role = roleLabel;
      roles[roleLabel] = (roles[roleLabel] || 0) + 1;
    });
    await conn.end();
    res.json({ users, stats: { total, actifs, roles } });
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});
//Création d’un nouvel utilisateur (SuperAdmin)
app.post('/api/admin/create-user', adminAuth(1), async (req, res) => {
  const { nom, prenom, email, role, password } = req.body;
  if (!nom || !prenom || !email || !role || !password) {
    return res.status(400).json({ error: "Tous les champs sont obligatoires." });
  }
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [exists] = await conn.execute('SELECT id FROM utilisateurs WHERE email = ?', [email]);
    if (exists.length > 0) {
      await conn.end();
      return res.status(400).json({ error: "Cet email existe déjà." });
    }
    // Mappe le label du rôle vers le role_id
    const roleMap = {
      'SuperAdmin': 1,
      'Secrétariat Central': 2,
      'Secrétariat Général': 3,
      'Chef de Service': 4,
      'DDPI': 5,
      'DGI': 6,
      'Commission': 7,
      'Comité': 8,
      'MMI': 9,
      'Demandeur': 10,
      'DGI/DDPI/Chef de Service': 6, // ou à affiner selon ton modèle
      'Commission/Comité': 7,
      'PNME': 11 // si tu as ce rôle
    };
    const role_id = roleMap[role] || 10;
    const hash = await bcrypt.hash(password, 10);
    await conn.execute(
      'INSERT INTO utilisateurs (nom, prenom, email, mot_de_passe, role_id, statut, created_at) VALUES (?, ?, ?, ?, ?, ?, NOW())',
      [nom, prenom, email, hash, role_id, 'ACTIF']
    );
    // Récupère le nouvel utilisateur pour retour
    const [rows] = await conn.execute('SELECT id, nom, prenom, email, role_id, statut FROM utilisateurs WHERE email=?', [email]);
    await conn.end();
    res.json({ success: true, newUser: rows[0] });
    // (Optionnel) Envoie un email d'activation ou d'information ici
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});
//Réinitialiser mot de passe SuperAdmin
app.post('/api/admin-reset-password/:token', async (req, res) => {
  const { token } = req.params;
  const { nouveau_mot_de_passe } = req.body;
  const conn = await mysql.createConnection(dbConfig);
  const [utilisateurs] = await conn.execute(
    'SELECT id FROM utilisateurs WHERE reset_token=? AND reset_token_expire > NOW()', [token]
  );
  if (utilisateurs.length === 0) {
    await conn.end();
    return res.status(400).json({ error: "Lien invalide ou expiré" });
  }
  const hash = await bcrypt.hash(nouveau_mot_de_passe, 10);
  await conn.execute(
    'UPDATE utilisateurs SET mot_de_passe=?, reset_token=NULL, reset_token_expire=NULL WHERE id=?',
    [hash, utilisateurs[0].id]
  );
  await conn.end();
  res.json({ success: true });
});


// =================== ROUTES SECRETAIRE CENTRAL ===================

// LOGIN SECRETAIRE CENTRAL
app.post('/api/login/secretaire', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  if (!email || !mot_de_passe) {
    return res.status(400).json({ error: "Email et mot de passe requis." });
  }
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      "SELECT * FROM utilisateurs WHERE email=? AND role_id=2 LIMIT 1",
      [email]
    );
    await conn.end();

    if (rows.length === 0) {
      return res.status(401).json({ error: 'Utilisateur inconnu ou non autorisé' });
    }
    const user = rows[0];

    const match = await bcrypt.compare(mot_de_passe, user.mot_de_passe);
    if (!match) {
      return res.status(401).json({ error: 'Mot de passe incorrect' });
    }
    if (user.statut !== 'ACTIF' || user.email_verifie != 1) {
      return res.status(403).json({ error: "Votre compte n'est pas activé. Vérifiez votre email." });
    }

    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
        nom: user.nom,
        prenom: user.prenom,
        role_id: user.role_id
      },
      JWT_SECRET,
      { expiresIn: '2h' }
    );

    const userToSend = {
      id: user.id,
      nom: user.nom,
      prenom: user.prenom,
      email: user.email,
      role_id: user.role_id,
      statut: user.statut,
      email_verifie: user.email_verifie
    };

    res.json({ token, user: userToSend });
  } catch (err) {
    console.error("Erreur /api/login/secretaire :", err);
    res.status(500).json({ error: 'Erreur serveur, contactez l’administrateur.' });
  }
});
//=====Liste des demandes===================================
app.get('/api/demandes', authSecretaire, async (req, res) => {
  try {
    const { statut } = req.query;
    let where = "d.statut IN ('DEPOSEE', 'RECEPTIONNEE', 'TRANSMISE_AU_SG', 'TRANSMISE_AU_DGI')";
    if (statut === 'RECEPTIONNEE') where = "d.statut = 'RECEPTIONNEE'";
    else if (statut === 'TRANSMISE') where = "d.statut IN ('TRANSMISE_AU_SG', 'TRANSMISE_AU_DGI')";
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, u.email AS demandeur_email, u.telephone AS demandeur_telephone, u.adresse AS demandeur_adresse,
              d.created_at AS date, d.statut, d.fichier_accuse
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE ${where}
       ORDER BY d.created_at DESC`
    );
    await conn.end();
    res.json({ demandes: rows });
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});
//=====================Historique d'une demande ======================
app.get('/api/demandes/:id/historique', authSecretaire, async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT s.*, u.nom AS utilisateur_nom, u.prenom AS utilisateur_prenom
       FROM suivi_demandes s
       LEFT JOIN utilisateurs u ON s.utilisateur_id = u.id
       WHERE s.demande_id = ?
       ORDER BY s.id DESC`, [demandeId]
    );
    await conn.end();
    res.json({ historique: rows });
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});
//===========================Accusé de réception ===============
app.post('/api/demandes/:id/accuser-reception', authSecretaire, async (req, res) => {
  const demandeId = req.params.id;
  let conn;
  try {
    if (req.user.role_id !== 2) {
      return res.status(403).json({ error: "Accès refusé : rôle non autorisé" });
    }
    conn = await mysql.createConnection(dbConfig);

    const [[demande]] = await conn.execute('SELECT * FROM demandes WHERE id=?', [demandeId]);
    if (!demande) {
      await conn.end();
      return res.status(404).json({ error: "Demande non trouvée" });
    }
    const [[user]] = await conn.execute('SELECT * FROM utilisateurs WHERE id=?', [demande.utilisateur_id]);
    if (!user) {
      await conn.end();
      return res.status(404).json({ error: "Utilisateur non trouvé" });
    }

    // Générer le PDF d'accusé de réception
    const pdfFile = await generateAccusePDF(demande, user);
    if (!pdfFile) {
      await conn.end();
      return res.status(500).json({ error: "Erreur lors de la génération du PDF" });
    }

    // Mettre à jour la demande (statut + fichier_accuse)
    const [updateResult] = await conn.execute(
      'UPDATE demandes SET statut = ?, fichier_accuse = ? WHERE id = ?',
      ['RECEPTIONNEE', pdfFile, demandeId]
    );
    if (updateResult.affectedRows === 0) {
      await conn.end();
      return res.status(500).json({ error: "La mise à jour du statut a échoué" });
    }

    // Notification pour le demandeur
    await conn.execute(
      'INSERT INTO notifications (utilisateur_id, type, message, demande_id, lu, created_at) VALUES (?, "ACCUSER_RECEPTION", ?, ?, 0, NOW())',
      [demande.utilisateur_id, `Votre accusé de réception est disponible pour la demande ${demande.reference}`, demandeId]
    );

    await enregistrerSuivi(conn, demandeId, req.user.id, 'ACCUSER_RECEPTION', `Accusé généré`, demande.statut, 'RECEPTIONNEE');
    await conn.end();
    res.json({ success: true, fichier_accuse: pdfFile });
  } catch (err) {
    if (conn) await conn.end();
    console.error('Erreur dans /accuser-reception:', err);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

app.get('/api/notifications', async (req, res) => {
  const user_id = req.query.user_id;
  if (!user_id) return res.status(400).json({ error: "user_id requis" });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT id, message, type, lu, created_at FROM notifications WHERE utilisateur_id = ? ORDER BY created_at DESC`,
      [user_id]
    );
    await conn.end();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});

app.post('/api/demandes/:id/transmettre-sg', authSecretaire, async (req, res) => {
  const demandeId = req.params.id;
  let conn;
  try {
    console.log('==> [transmettre-sg] appelée pour demandeId:', demandeId, '| user:', req.user);

    conn = await mysql.createConnection(dbConfig);

    const [[demande]] = await conn.execute('SELECT * FROM demandes WHERE id=?', [demandeId]);
    if (!demande) {
      console.warn('==> [transmettre-sg] Demande non trouvée:', demandeId);
      await conn.end();
      return res.status(404).json({ error: "Demande non trouvée" });
    }

    const [updateResult] = await conn.execute(
      'UPDATE demandes SET statut=? WHERE id=?',
      ['TRANSMISE_AU_SG', demandeId]
    );
    console.log('==> [transmettre-sg] Résultat UPDATE:', updateResult);

    if (updateResult.affectedRows === 0) {
      await conn.end();
      console.error('==> [transmettre-sg] La mise à jour du statut a échoué');
      return res.status(400).json({ error: "La mise à jour a échoué" });
    }

    await enregistrerSuivi(conn, demandeId, req.user.id, 'TRANSMISSION_SG', `Transmise au SG`, demande.statut, 'TRANSMISE_AU_SG');

    await conn.end();
    res.json({ success: true });
  } catch (err) {
    if (conn) await conn.end();
    console.error('==> [transmettre-sg] Erreur fatale:', err);
    res.status(500).json({ error: "Erreur serveur", details: err.message });
  }
});

app.post('/api/demandes/:id/transmettre-dgi', authSecretaire, async (req, res) => {
  const demandeId = req.params.id;
  let conn;
  try {
    console.log('==> [transmettre-dgi] appelée pour demandeId:', demandeId, '| user:', req.user);

    conn = await mysql.createConnection(dbConfig);

    const [[demande]] = await conn.execute('SELECT * FROM demandes WHERE id=?', [demandeId]);
    if (!demande) {
      console.warn('==> [transmettre-dgi] Demande non trouvée:', demandeId);
      await conn.end();
      return res.status(404).json({ error: "Demande non trouvée" });
    }

    const [updateResult] = await conn.execute(
      'UPDATE demandes SET statut = ? WHERE id = ?',
      ['TRANSMISE_AU_DGI', demandeId]
    );
    console.log('==> [transmettre-dgi] Résultat UPDATE:', updateResult);

    if (updateResult.affectedRows === 0) {
      await conn.end();
      console.error('==> [transmettre-dgi] La mise à jour du statut a échoué');
      return res.status(400).json({ error: "La mise à jour du statut a échoué" });
    }

    await enregistrerSuivi(conn, demandeId, req.user.id, 'TRANSMISSION_DGI', `Transmise à la DGI`, demande.statut, 'TRANSMISE_AU_DGI');

    await conn.end();

    res.json({ success: true });

  } catch (err) {
    if (conn) await conn.end();
    console.error('==> [transmettre-dgi] Erreur fatale:', err);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

//======Fonction utilitaire d’historique===========
async function enregistrerSuivi(conn, demandeId, utilisateurId, action, message, statutPrecedent, nouveauStatut, donneesSupplementaires = null) {
  await conn.execute(
    `INSERT INTO suivi_demandes (demande_id, utilisateur_id, action, message, statut_precedent, nouveau_statut, date_action, donnees_supplementaires)
     VALUES (?, ?, ?, ?, ?, ?, NOW(), ?)`,
    [demandeId, utilisateurId, action, message, statutPrecedent, nouveauStatut, donneesSupplementaires ? JSON.stringify(donneesSupplementaires) : null]
  );
}
// Route pour récupérer les demandes avec accusé de réception (statut = RECEPTIONNEE)
app.get('/api/demandes/accuses-reception', authSecretaire, async (req, res) => {
  let conn;
  try {
    conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, u.email AS demandeur_email, u.telephone AS demandeur_telephone, u.adresse AS demandeur_adresse,
              d.created_at AS date, d.statut, d.fichier_accuse
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE d.statut = 'RECEPTIONNEE' AND d.fichier_accuse IS NOT NULL
       ORDER BY d.created_at DESC`
    );
    await conn.end();
    res.json({ demandes: rows });
  } catch (err) {
    if (conn) await conn.end();
    console.error('Erreur dans /accuses-reception:', err);
    res.status(500).json({ error: "Erreur serveur : " + err.message });
  }
});

//=======Route de login Secrétaire Général=======================
app.post('/api/login/secretaire-general', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      "SELECT * FROM utilisateurs WHERE email=? AND role_id=3 LIMIT 1", [email]
    );
    await conn.end();
    if (rows.length === 0) return res.status(401).json({ error: 'Utilisateur inconnu ou non autorisé' });
    const user = rows[0];
    const match = await bcrypt.compare(mot_de_passe, user.mot_de_passe);
    if (!match) return res.status(401).json({ error: 'Mot de passe incorrect' });
    if (user.statut !== 'ACTIF' || user.email_verifie !== 1) {
      return res.status(403).json({ error: "Veuillez activer votre compte via l'email reçu." });
    }
    const token = jwt.sign(
      { id: user.id, role_id: user.role_id, nom: user.nom, prenom: user.prenom, email: user.email },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    res.json({ token, user: { id: user.id, nom: user.nom, prenom: user.prenom, email: user.email, role_id: user.role_id } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});
//============Routes principales pour Secrétaire Général====================

// Liste des demandes à traiter (statut RECEPTIONNEE ou TRANSMISE)
app.get('/api/demandes-a-traiter', authSecretaireGeneral, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, d.created_at AS date, d.statut
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE d.statut IN ('RECEPTIONNEE', 'TRANSMISE')
       ORDER BY d.created_at DESC`
    );
    await conn.end();
    res.json({ demandes: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Consultation détaillée d'une demande
app.get('/api/demande/:id', authSecretaireGeneral, async (req, res) => {
  const { id } = req.params;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.*, u.nom AS demandeur_nom, u.prenom AS demandeur_prenom, u.email AS demandeur_email, u.telephone AS demandeur_telephone, u.adresse AS demandeur_adresse
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE d.id = ?`, [id]
    );
    await conn.end();
    if (rows.length === 0) return res.status(404).json({ error: "Demande introuvable" });
    const demande = rows[0];
    demande.fichiers = demande.fichiers ? JSON.parse(demande.fichiers) : null;
    res.json({ demande });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Ajouter une annotation (commentaire + historique)
app.post('/api/demande/:id/annoter', authSecretaireGeneral, async (req, res) => {
  const { id } = req.params;
  const { commentaire } = req.body;
  const utilisateur_id = req.user.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message, date_action)
       VALUES (?, NULL, NULL, ?, 'ANNOTATION', ?, NOW())`,
      [id, utilisateur_id, commentaire]
    );
    await conn.end();
    res.json({ success: true, message: 'Annotation ajoutée.' });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Transmettre une demande au Ministre (mise à jour statut + historique)
app.post('/api/demande/:id/transmettre', authSecretaireGeneral, async (req, res) => {
  const { id } = req.params;
  const utilisateur_id = req.user.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandes] = await conn.execute('SELECT statut FROM demandes WHERE id=?', [id]);
    if (demandes.length === 0) {
      await conn.end();
      return res.status(404).json({ error: "Demande introuvable" });
    }
    const statutPrecedent = demandes[0].statut;
    await conn.execute(
      "UPDATE demandes SET statut='TRANSMISE_AU_MINISTRE', updated_at=NOW() WHERE id=?",
      [id]
    );
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message, date_action)
       VALUES (?, ?, 'TRANSMISE_AU_MINISTRE', ?, 'TRANSMISSION', 'Demande transmise au Ministre', NOW())`,
      [id, statutPrecedent, utilisateur_id]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Transmettre une demande à la DGI (mise à jour statut + historique)
app.post('/api/demande/:id/transmettre-dgi', authSecretaireGeneral, async (req, res) => {
  const { id } = req.params;
  const utilisateur_id = req.user.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandes] = await conn.execute('SELECT statut FROM demandes WHERE id=?', [id]);
    if (demandes.length === 0) {
      await conn.end();
      return res.status(404).json({ error: "Demande introuvable" });
    }
    const statutPrecedent = demandes[0].statut;
    await conn.execute(
      "UPDATE demandes SET statut='TRANSMISE_AU_DGI', updated_at=NOW() WHERE id=?",
      [id]
    );
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message, date_action)
       VALUES (?, ?, 'TRANSMISE_AU_DGI', ?, 'TRANSMISSION', 'Demande transmise au DGI', NOW())`,
      [id, statutPrecedent, utilisateur_id]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Historique d'une demande
app.get('/api/demande/:id/historique', authSecretaireGeneral, async (req, res) => {
  const { id } = req.params;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT s.id, s.statut_precedent, s.nouveau_statut, s.action, s.message, s.date_action,
              u.nom AS utilisateur_nom
       FROM suivi_demandes s
       LEFT JOIN utilisateurs u ON s.utilisateur_id = u.id
       WHERE s.demande_id = ?
       ORDER BY s.date_action ASC`, [id]
    );
    await conn.end();
    res.json({ historique: rows });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Historique global des transmissions
app.get('/api/historique-transmissions', authSecretaireGeneral, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT s.id, d.reference AS demande_reference, s.date_action, u.nom AS utilisateur_nom,
              s.nouveau_statut, s.message
       FROM suivi_demandes s
       JOIN demandes d ON s.demande_id = d.id
       JOIN utilisateurs u ON s.utilisateur_id = u.id
       WHERE s.action = 'TRANSMISSION'
       ORDER BY s.date_action DESC`
    );
    await conn.end();
    res.json({ historique: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

//==============DGI DDPI ======================

//========Routes de login=============
// Login DDPI
app.post('/api/login/ddpi', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      "SELECT * FROM utilisateurs WHERE email = ? AND role_id = 5 LIMIT 1", [email]
    );
    await conn.end();
    if (rows.length === 0) return res.status(401).json({ error: 'Utilisateur inconnu ou non autorisé' });
    const user = rows[0];
    const match = await bcrypt.compare(mot_de_passe, user.mot_de_passe);
    if (!match) return res.status(401).json({ error: 'Mot de passe incorrect' });
    if (user.statut !== 'ACTIF' || user.email_verifie !== 1) {
      return res.status(403).json({ error: "Veuillez activer votre compte via l'email reçu." });
    }
    const token = jwt.sign(
      { id: user.id, role_id: user.role_id, nom: user.nom, prenom: user.prenom, email: user.email },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    res.json({ token, user: { id: user.id, nom: user.nom, prenom: user.prenom, email: user.email, role_id: user.role_id } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Login DGI
app.post('/api/login/dgi', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      "SELECT * FROM utilisateurs WHERE email = ? AND role_id = 6 LIMIT 1", [email]
    );
    await conn.end();
    if (rows.length === 0) return res.status(401).json({ error: 'Utilisateur inconnu ou non autorisé' });
    const user = rows[0];
    const match = await bcrypt.compare(mot_de_passe, user.mot_de_passe);
    if (!match) return res.status(401).json({ error: 'Mot de passe incorrect' });
    if (user.statut !== 'ACTIF' || user.email_verifie !== 1) {
      return res.status(403).json({ error: "Veuillez activer votre compte via l'email reçu." });
    }
    const token = jwt.sign(
      { id: user.id, role_id: user.role_id, nom: user.nom, prenom: user.prenom, email: user.email },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    res.json({ token, user: { id: user.id, nom: user.nom, prenom: user.prenom, email: user.email, role_id: user.role_id } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});
//========Routes DDPI===============
// Statistiques DDPI
app.get('/api/ddpi/stats', authDDPI, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT statut, COUNT(*) AS count FROM demandes
       WHERE JSON_EXTRACT(donnees, '$.departement_id') = ?
       GROUP BY statut`,
      [req.user.departement_id || 1]
    );
    await conn.end();

    const stats = [
      { id: '1', label: 'En attente', value: 0, icon: 'clock', color: 'blue' },
      { id: '2', label: 'Validées', value: 0, icon: 'check', color: 'green' },
      { id: '3', label: 'En cours', value: 0, icon: 'exclamation', color: 'orange' },
      { id: '4', label: 'Rejetées', value: 0, icon: 'times', color: 'red' },
    ];

    rows.forEach(row => {
      if (['TRANSMISE_DDPI'].includes(row.statut)) stats[0].value += row.count;
      if (['VALIDEE_DDPI'].includes(row.statut)) stats[1].value += row.count;
      if (['EN_COURS_DDPI'].includes(row.statut)) stats[2].value += row.count;
      if (['REJETEE', 'RETOURNEE'].includes(row.statut)) stats[3].value += row.count;
    });

    res.json({ stats });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur stats DDPI' });
  }
});

// Notifications DDPI
app.get('/api/ddpi/notifications', authDDPI, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT id, message AS title, message, created_at AS date, lu AS isNew
       FROM notifications WHERE utilisateur_id = ? ORDER BY created_at DESC LIMIT 10`,
      [req.user.id]
    );
    await conn.end();
    res.json({ notifications: rows.map(n => ({ ...n, isNew: n.isNew === 0 })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur notifications DDPI' });
  }
});

// Récupération des demandes pour DDPI
app.get('/api/ddpi/demandes', authDDPI, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, u.prenom AS demandeur_prenom, d.statut, d.created_at, d.type, d.donnees
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE JSON_EXTRACT(d.donnees, '$.departement_id') = ?
       ORDER BY d.created_at DESC LIMIT 50`,
      [req.user.departement_id || 1]
    );
    await conn.end();
    res.json({
      demandes: rows.map(d => ({
        ...d,
        demandeur: `${d.demandeur_nom} ${d.demandeur_prenom}`,
        donnees: d.donnees ? JSON.parse(d.donnees) : {}
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur demandes DDPI' });
  }
});

// Commentaire DDPI
app.post('/api/ddpi/demandes/:id/commentaire', authDDPI, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;
  if (!commentaire) return res.status(400).json({ error: 'Commentaire requis' });

  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut, donnees FROM demandes WHERE id=?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;

    await conn.execute(
      `UPDATE demandes SET donnees = JSON_SET(IFNULL(donnees, '{}'), '$.commentaire_ddpi', ?) WHERE id = ?`,
      [commentaire, demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'COMMENTAIRE_DDPI', commentaire, oldStatus, oldStatus);
    await conn.end();
    res.json({ success: true, message: 'Commentaire DDPI ajouté/modifié' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur commentaire DDPI' });
  }
});

// Validation DDPI
app.post('/api/ddpi/demandes/:id/valider', authDDPI, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;

  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut, donnees FROM demandes WHERE id=?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;

    await conn.execute(
      `UPDATE demandes SET statut = 'VALIDEE_DDPI', donnees = JSON_SET(IFNULL(donnees, '{}'), '$.commentaire_ddpi_validation', ?) WHERE id = ?`,
      [commentaire || '', demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'VALIDATION_DDPI', commentaire || 'Demande validée par DDPI', oldStatus, 'VALIDEE_DDPI');
    await conn.end();
    res.json({ success: true, message: 'Demande validée par DDPI' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur validation DDPI' });
  }
});

// Retour DDPI
app.post('/api/ddpi/demandes/:id/retour', authDDPI, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;
  if (!commentaire) return res.status(400).json({ error: 'Commentaire obligatoire' });

  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut, donnees FROM demandes WHERE id=?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;

    await conn.execute(
      `UPDATE demandes SET statut = 'RETOURNEE', donnees = JSON_SET(IFNULL(donnees, '{}'), '$.commentaire_ddpi_retour', ?) WHERE id = ?`,
      [commentaire, demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'RETOUR_DDPI', commentaire, oldStatus, 'RETOURNEE');
    await conn.end();
    res.json({ success: true, message: 'Demande retournée par DDPI' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur retour DDPI' });
  }
});

// Transmission DDPI vers DGI
app.post('/api/ddpi/demandes/:id/transmettre', authDDPI, async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute('SELECT statut FROM demandes WHERE id=?', [demandeId]);
    if (rows.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    if (rows[0].statut !== 'VALIDEE_DDPI') { await conn.end(); return res.status(400).json({ error: 'Demande non validée' }); }
    const oldStatus = rows[0].statut;

    await conn.execute(
      `UPDATE demandes SET statut = 'TRANSMISE_A_DGI' WHERE id = ?`,
      [demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'TRANSMISSION_DDPI', 'Transmise à la DGI', oldStatus, 'TRANSMISE_A_DGI');
    await conn.end();
    res.json({ success: true, message: 'Demande transmise à la DGI' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur transmission DDPI' });
  }
});

// Historique DDPI
app.get('/api/ddpi/demandes/:id/historique', authDDPI, async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT s.id, s.action, s.message, s.date_action, s.statut_precedent, s.nouveau_statut,
              u.nom AS utilisateur_nom, u.prenom AS utilisateur_prenom
       FROM suivi_demandes s
       LEFT JOIN utilisateurs u ON s.utilisateur_id = u.id
       WHERE s.demande_id = ? ORDER BY s.date_action ASC`,
      [demandeId]
    );
    await conn.end();
    res.json({
      historique: rows.map(h => ({
        ...h,
        utilisateur: h.utilisateur_nom ? `${h.utilisateur_nom} ${h.utilisateur_prenom}` : 'Système'
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur historique DDPI' });
  }
});
//======Route DGI==================
// Statistiques DGI
app.get('/api/dgi/stats', authDGI, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT statut, COUNT(*) AS count FROM demandes GROUP BY statut`
    );
    await conn.end();

    const stats = [
      { id: '1', label: 'En attente', value: 0, icon: 'fas fa-clock', color: 'blue' },
      { id: '2', label: 'Validées', value: 0, icon: 'fas fa-check', color: 'green' },
      { id: '3', label: 'En cours', value: 0, icon: 'fas fa-exclamation', color: 'yellow' },
      { id: '4', label: 'Rejetées', value: 0, icon: 'fas fa-times', color: 'red' },
    ];

    rows.forEach(row => {
      if (['REÇUE', 'EN_ATTENTE_DECISION_CIRCUIT'].includes(row.statut)) stats[0].value += row.count;
      if (['VALIDEE_DGI', 'TRANSMISE_MINISTERE'].includes(row.statut)) stats[1].value += row.count;
      if (['EN_COURS_DGI'].includes(row.statut)) stats[2].value += row.count;
      if (['REJETEE', 'RETOURNEE'].includes(row.statut)) stats[3].value += row.count;
    });

    res.json({ stats });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur stats DGI' });
  }
});

// Notifications DGI
app.get('/api/dgi/notifications', authDGI, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT id, message AS title, message, created_at AS date, lu AS isNew
       FROM notifications WHERE utilisateur_id = ? ORDER BY created_at DESC LIMIT 10`,
      [req.user.id]
    );
    await conn.end();
    res.json({ notifications: rows.map(n => ({ ...n, isNew: n.isNew === 0 })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur notifications DGI' });
  }
});

// Récupération des demandes pour DGI
app.get('/api/dgi/demandes', authDGI, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, u.prenom AS demandeur_prenom, d.statut, d.created_at, d.type, d.donnees
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       ORDER BY d.created_at DESC LIMIT 50`
    );
    await conn.end();
    res.json({
      demandes: rows.map(d => ({
        ...d,
        demandeur: `${d.demandeur_nom} ${d.demandeur_prenom}`,
        donnees: d.donnees ? JSON.parse(d.donnees) : {}
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur demandes DGI' });
  }
});

// Commentaire DGI
app.post('/api/dgi/demandes/:id/commentaire', authDGI, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;
  if (!commentaire) return res.status(400).json({ error: 'Commentaire requis' });

  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut, donnees FROM demandes WHERE id=?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;

    await conn.execute(
      `UPDATE demandes SET donnees = JSON_SET(IFNULL(donnees, '{}'), '$.commentaire_dgi', ?) WHERE id = ?`,
      [commentaire, demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'COMMENTAIRE_DGI', commentaire, oldStatus, oldStatus);
    await conn.end();
    res.json({ success: true, message: 'Commentaire ajouté/modifié avec succès' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de l’ajout du commentaire' });
  }
});

// Validation DGI
app.post('/api/dgi/demandes/:id/valider', authDGI, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;

  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut, donnees FROM demandes WHERE id=?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;

    await conn.execute(
      `UPDATE demandes SET statut = 'VALIDEE_DGI', donnees = JSON_SET(IFNULL(donnees, '{}'), '$.commentaire_dgi_validation', ?) WHERE id = ?`,
      [commentaire || '', demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'VALIDATION_DGI', commentaire || 'Demande validée', oldStatus, 'VALIDEE_DGI');
    await conn.end();
    res.json({ success: true, message: 'Demande validée avec succès' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la validation' });
  }
});

// Retour DGI (demande de modification)
app.post('/api/dgi/demandes/:id/retour', authDGI, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;
  if (!commentaire) return res.status(400).json({ error: 'Commentaire obligatoire pour retour' });

  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut, donnees FROM demandes WHERE id=?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;

    await conn.execute(
      `UPDATE demandes SET statut = 'RETOURNEE', donnees = JSON_SET(IFNULL(donnees, '{}'), '$.commentaire_dgi_retour', ?) WHERE id = ?`,
      [commentaire, demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'RETOUR_DGI', commentaire, oldStatus, 'RETOURNEE');
    await conn.end();
    res.json({ success: true, message: 'Demande retournée pour modification' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors du retour' });
  }
});

// Transmission DGI (vers ministère)
app.post('/api/dgi/demandes/:id/transmettre', authDGI, async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute('SELECT statut FROM demandes WHERE id=?', [demandeId]);
    if (rows.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    if (rows[0].statut !== 'VALIDEE_DGI') { await conn.end(); return res.status(400).json({ error: 'Demande non validée, transmission impossible' }); }
    const oldStatus = rows[0].statut;

    await conn.execute(
      `UPDATE demandes SET statut = 'TRANSMISE_MINISTERE' WHERE id = ?`,
      [demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'TRANSMISSION_DGI', 'Transmise au ministère', oldStatus, 'TRANSMISE_MINISTERE');
    await conn.end();
    res.json({ success: true, message: 'Demande transmise au ministère' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la transmission' });
  }
});

// Historique des actions sur une demande pour DGI
app.get('/api/dgi/demandes/:id/historique', authDGI, async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT action, message, date_action, statut_precedent, nouveau_statut
       FROM suivi_demandes WHERE demande_id = ? ORDER BY date_action ASC`, [demandeId]
    );
    await conn.end();
    res.json({ historique: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur historique' });
  }
});
//===========Chef de service==================
// Middleware auth Chef de Service (role_id = 4)
function authChefService(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader) return res.status(401).json({ error: 'Token manquant' });
  const token = authHeader.split(' ')[1];
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role_id !== 4) return res.status(403).json({ error: 'Accès refusé' });
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Token invalide ou expiré' });
  }
}

// Login Chef de Service
app.post('/api/login/chef-service', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      "SELECT * FROM utilisateurs WHERE email=? AND role_id=4 LIMIT 1", [email]
    );
    await conn.end();
    if (rows.length === 0) return res.status(401).json({ error: 'Utilisateur inconnu ou non autorisé' });
    const user = rows[0];
    const match = await bcrypt.compare(mot_de_passe, user.mot_de_passe);
    if (!match) return res.status(401).json({ error: 'Mot de passe incorrect' });
    if (user.statut !== 'ACTIF' || user.email_verifie !== 1) {
      return res.status(403).json({ error: "Veuillez activer votre compte via l'email reçu." });
    }
    const token = jwt.sign(
      { id: user.id, role_id: user.role_id, nom: user.nom, prenom: user.prenom, email: user.email },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    res.json({ token, user: { id: user.id, nom: user.nom, prenom: user.prenom, email: user.email, role_id: user.role_id } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Statistiques Chef de Service
app.get('/api/chef-service/stats', authChefService, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT statut, COUNT(*) AS count FROM demandes
       WHERE statut IN ('REÇUE', 'TRANSMISE_CHEF', 'VALIDEE_CHEF', 'RETOURNEE')
       GROUP BY statut`
    );
    await conn.end();

    const stats = [
      { id: '1', label: 'À traiter', value: 0, icon: 'fas fa-clock', color: '#faad14' },
      { id: '2', label: 'Validées', value: 0, icon: 'fas fa-check', color: '#52c41a' },
      { id: '3', label: 'Retournées', value: 0, icon: 'fas fa-times', color: '#f5222d' },
    ];

    rows.forEach(row => {
      if (row.statut === 'REÇUE' || row.statut === 'TRANSMISE_CHEF') stats[0].value += row.count;
      else if (row.statut === 'VALIDEE_CHEF') stats[1].value += row.count;
      else if (row.statut === 'RETOURNEE') stats[2].value += row.count;
    });

    res.json({ stats });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur statistiques Chef de Service' });
  }
});

// Notifications Chef de Service
app.get('/api/chef-service/notifications', authChefService, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT id, message AS title, message, created_at AS date, lu AS isNew
       FROM notifications WHERE utilisateur_id=? ORDER BY created_at DESC LIMIT 10`,
      [req.user.id]
    );
    await conn.end();
    res.json({ notifications: rows.map(n => ({ ...n, isNew: n.isNew === 0 })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur notifications Chef de Service' });
  }
});

// Récupération demandes Chef de Service
app.get('/api/chef-service/demandes', authChefService, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, u.prenom AS demandeur_prenom, d.statut, d.created_at, d.type, d.donnees
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE d.statut IN ('REÇUE', 'TRANSMISE_CHEF', 'VALIDEE_CHEF', 'RETOURNEE')
       ORDER BY d.created_at DESC`
    );
    await conn.end();
    res.json({
      demandes: rows.map(d => ({
        ...d,
        demandeur: `${d.demandeur_nom} ${d.demandeur_prenom}`,
        donnees: d.donnees ? JSON.parse(d.donnees) : {}
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur récupération demandes Chef de Service' });
  }
});

// Historique d'une demande Chef de Service
app.get('/api/chef-service/demandes/:id/historique', authChefService, async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT s.id, s.action, s.message, s.date_action, s.statut_precedent, s.nouveau_statut,
              u.nom AS utilisateur_nom, u.prenom AS utilisateur_prenom
       FROM suivi_demandes s
       LEFT JOIN utilisateurs u ON s.utilisateur_id = u.id
       WHERE s.demande_id = ? ORDER BY s.date_action ASC`,
      [demandeId]
    );
    await conn.end();
    res.json({
      historique: rows.map(h => ({
        ...h,
        utilisateur: h.utilisateur_nom ? `${h.utilisateur_nom} ${h.utilisateur_prenom}` : 'Système'
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur historique Chef de Service' });
  }
});

// Ajouter un commentaire Chef de Service
app.post('/api/chef-service/demandes/:id/commentaire', authChefService, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;
  if (!commentaire) return res.status(400).json({ error: 'Commentaire requis' });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut FROM demandes WHERE id = ?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;
    await enregistrerSuivi(conn, demandeId, req.user.id, 'COMMENTAIRE_CHEF_SERVICE', commentaire, oldStatus, oldStatus);
    await conn.end();
    res.json({ success: true, message: 'Commentaire ajouté' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur ajout commentaire Chef de Service' });
  }
});

// Valider une demande Chef de Service
app.post('/api/chef-service/demandes/:id/valider', authChefService, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut FROM demandes WHERE id = ?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;
    await conn.execute(
      `UPDATE demandes SET statut = 'VALIDEE_CHEF' WHERE id = ?`,
      [demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'VALIDATION_CHEF_SERVICE', commentaire || 'Demande validée', oldStatus, 'VALIDEE_CHEF');
    await conn.end();
    res.json({ success: true, message: 'Demande validée' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur validation Chef de Service' });
  }
});

// Retourner une demande Chef de Service
app.post('/api/chef-service/demandes/:id/retour', authChefService, async (req, res) => {
  const demandeId = req.params.id;
  const { commentaire } = req.body;
  if (!commentaire) return res.status(400).json({ error: 'Commentaire obligatoire' });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut FROM demandes WHERE id = ?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;
    await conn.execute(
      `UPDATE demandes SET statut = 'RETOURNEE' WHERE id = ?`,
      [demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'RETOUR_CHEF_SERVICE', commentaire, oldStatus, 'RETOURNEE');
    await conn.end();
    res.json({ success: true, message: 'Demande retournée' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur retour Chef de Service' });
  }
});

// Transmettre une demande Chef de Service vers DDPI
app.post('/api/chef-service/demandes/:id/transmettre', authChefService, async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [demandeResult] = await conn.execute('SELECT statut FROM demandes WHERE id = ?', [demandeId]);
    if (demandeResult.length === 0) { await conn.end(); return res.status(404).json({ error: 'Demande non trouvée' }); }
    const oldStatus = demandeResult[0].statut;
    await conn.execute(
      `UPDATE demandes SET statut = 'TRANSMISE_A_DDPI' WHERE id = ?`,
      [demandeId]
    );
    await enregistrerSuivi(conn, demandeId, req.user.id, 'TRANSMISSION_CHEF_SERVICE', 'Transmise à la DDPI', oldStatus, 'TRANSMISE_A_DDPI');
    await conn.end();
    res.json({ success: true, message: 'Demande transmise à la DDPI' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur transmission Chef de Service' });
  }
});


//=== Variantes==============================

// POST /api/demandes/:id/rejeter
app.post('/api/demandes/:id/rejeter', authRole([4,5,6]), async (req, res) => {
  const demandeId = req.params.id;
  const { motif } = req.body;
  if (!motif) return res.status(400).json({ error: 'Motif obligatoire' });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [[demande]] = await conn.execute('SELECT statut, utilisateur_id FROM demandes WHERE id=?', [demandeId]);
    if (!demande) return res.status(404).json({ error: 'Demande non trouvée' });
    await conn.execute('UPDATE demandes SET statut="REJETEE" WHERE id=?', [demandeId]);
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [demandeId, demande.statut, 'REJETEE', req.user.id, 'REJET', motif]
    );
    await conn.execute(
      `INSERT INTO notifications (utilisateur_id, type, message, lu, created_at)
       VALUES (?, "REJET", ?, 0, NOW())`,
      [demande.utilisateur_id, `Votre demande a été rejetée : ${motif}`]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur lors du rejet' });
  }
});

// POST /api/demandes/:id/complement
app.post('/api/demandes/:id/complement', authRole([4,5]), async (req, res) => {
  const demandeId = req.params.id;
  const { message } = req.body;
  if (!message) return res.status(400).json({ error: 'Message obligatoire' });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [[demande]] = await conn.execute('SELECT statut, utilisateur_id FROM demandes WHERE id=?', [demandeId]);
    if (!demande) return res.status(404).json({ error: 'Demande non trouvée' });
    await conn.execute('UPDATE demandes SET statut="PIECES_MANQUANTES" WHERE id=?', [demandeId]);
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [demandeId, demande.statut, 'PIECES_MANQUANTES', req.user.id, 'COMPLEMENT', message]
    );
    await conn.execute(
      `INSERT INTO notifications (utilisateur_id, type, message, lu, created_at)
       VALUES (?, "COMPLEMENT", ?, 0, NOW())`,
      [demande.utilisateur_id, `Complément demandé : ${message}`]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur lors de la demande de complément' });
  }
});

// POST /api/demandes/:id/retour-etape
app.post('/api/demandes/:id/retour-etape', authRole([4,6,11]), async (req, res) => {
  const demandeId = req.params.id;
  const { nouvelle_etape, message } = req.body;
  if (!nouvelle_etape) return res.status(400).json({ error: 'Nouvelle étape obligatoire' });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [[demande]] = await conn.execute('SELECT statut, utilisateur_id FROM demandes WHERE id=?', [demandeId]);
    if (!demande) return res.status(404).json({ error: 'Demande non trouvée' });
    await conn.execute('UPDATE demandes SET statut=? WHERE id=?', [nouvelle_etape, demandeId]);
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [demandeId, demande.statut, nouvelle_etape, req.user.id, 'RETOUR_ETAPE', message]
    );
    await conn.execute(
      `INSERT INTO notifications (utilisateur_id, type, message, lu, created_at)
       VALUES (?, "RETOUR", ?, 0, NOW())`,
      [demande.utilisateur_id, `Votre dossier a été renvoyé à une étape précédente : ${message}`]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur lors du retour à l\'étape' });
  }
});


// POST /api/demandes/:id/solliciter-avis
app.post('/api/demandes/:id/solliciter-avis', authRole([6]), async (req, res) => {
  const demandeId = req.params.id;
  const { commission_id, message } = req.body;
  if (!commission_id) return res.status(400).json({ error: 'Commission obligatoire' });
  try {
    const conn = await mysql.createConnection(dbConfig);
    await conn.execute(
      `INSERT INTO avis_commissions (demande_id, commission_id, type_avis, observations)
       VALUES (?, ?, 'AJOURNE', ?)`,
      [demandeId, commission_id, message || 'Avis multisectoriel sollicité']
    );
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [demandeId, 'EN_COURS_DGI', 'EN_ATTENTE_AVIS_COMMISSION', req.user.id, 'SOLLICITATION_AVIS', message]
    );
    // Optionnel : notification aux membres de la commission
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur lors de la sollicitation d\'avis' });
  }
});


// POST /api/demandes/:id/cloturer
app.post('/api/demandes/:id/cloturer', authRole([6,1]), async (req, res) => {
  const demandeId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [[demande]] = await conn.execute('SELECT statut, utilisateur_id FROM demandes WHERE id=?', [demandeId]);
    if (!demande) return res.status(404).json({ error: 'Demande non trouvée' });
    await conn.execute('UPDATE demandes SET statut="CLOTUREE" WHERE id=?', [demandeId]);
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [demandeId, demande.statut, 'CLOTUREE', req.user.id, 'CLOTURE', 'Demande clôturée et archivée']
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur lors de la clôture' });
  }
});


// POST /api/demandes/:id/relancer
app.post('/api/demandes/:id/relancer', authRole([4,5,6]), async (req, res) => {
  const demandeId = req.params.id;
  const { type_relance, message } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [[demande]] = await conn.execute('SELECT utilisateur_id FROM demandes WHERE id=?', [demandeId]);
    if (!demande) return res.status(404).json({ error: 'Demande non trouvée' });
    await conn.execute(
      `INSERT INTO relances (demande_id, type_relance, destinataire_id, message)
       VALUES (?, ?, ?, ?)`,
      [demandeId, type_relance, demande.utilisateur_id, message]
    );
    await conn.execute(
      `INSERT INTO notifications (utilisateur_id, type, message, lu, created_at)
       VALUES (?, "RELANCE", ?, 0, NOW())`,
      [demande.utilisateur_id, message]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur lors de la relance' });
  }
});

// =======Comité et Commission=====

// Login Commission/Comité
app.post('/api/login/commission', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      "SELECT * FROM utilisateurs WHERE email=? AND role_id IN (7,8) LIMIT 1", [email]
    );
    await conn.end();
    if (rows.length === 0) return res.status(401).json({ error: 'Utilisateur inconnu ou non autorisé' });
    const user = rows[0];
    const match = await bcrypt.compare(mot_de_passe, user.mot_de_passe);
    if (!match) return res.status(401).json({ error: 'Mot de passe incorrect' });
    if (user.statut !== 'ACTIF' || user.email_verifie !== 1) {
      return res.status(403).json({ error: "Veuillez activer votre compte via l'email reçu." });
    }
    const token = jwt.sign(
      { id: user.id, role_id: user.role_id, nom: user.nom, prenom: user.prenom, email: user.email },
      JWT_SECRET,
      { expiresIn: '2h' }
    );
    res.json({ token, user: { id: user.id, nom: user.nom, prenom: user.prenom, email: user.email, role_id: user.role_id } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Statistiques Commission/Comité
app.get('/api/commission/stats', authCommission, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT statut, COUNT(*) AS count FROM demandes WHERE statut IN ('EN_ATTENTE_AVIS_COMMISSION','EN_ATTENTE_AVIS_COMITE','EN_COURS_COMMISSION','EN_COURS_COMITE') GROUP BY statut`
    );
    await conn.end();
    const stats = [
      { id: '1', label: 'À examiner', value: 0, icon: 'fas fa-clock', color: '#016b5b' },
      { id: '2', label: 'Validés', value: 0, icon: 'fas fa-check', color: '#43a047' },
      { id: '3', label: 'Réserves', value: 0, icon: 'fas fa-exclamation', color: '#ffb300' },
      { id: '4', label: 'Rejetés', value: 0, icon: 'fas fa-times', color: '#d32f2f' },
    ];
    rows.forEach(row => {
      if (row.statut.includes('EN_ATTENTE')) stats[0].value += row.count;
      if (row.statut.includes('VALIDE')) stats[1].value += row.count;
      if (row.statut.includes('RESERVE')) stats[2].value += row.count;
      if (row.statut.includes('REJETE')) stats[3].value += row.count;
    });
    res.json({ stats });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur stats commission' });
  }
});

// Notifications Commission/Comité
app.get('/api/commission/notifications', authCommission, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT id, message AS title, message, created_at AS date, lu AS isNew
       FROM notifications WHERE utilisateur_id=? ORDER BY created_at DESC LIMIT 10`, [req.user.id]
    );
    await conn.end();
    res.json({ notifications: rows.map(n => ({ ...n, isNew: n.isNew === 0 })) });
  } catch (err) {
    res.status(500).json({ error: 'Erreur notifications commission' });
  }
});

// Dossiers à traiter Commission/Comité
app.get('/api/commission/dossiers', authCommission, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, u.prenom AS demandeur_prenom, d.statut, d.created_at, d.type, d.donnees
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE d.statut IN ('EN_ATTENTE_AVIS_COMMISSION','EN_ATTENTE_AVIS_COMITE')
       ORDER BY d.created_at DESC LIMIT 50`
    );
    await conn.end();
    res.json({
      dossiers: rows.map(d => ({
        ...d,
        demandeur: `${d.demandeur_nom} ${d.demandeur_prenom}`,
        donnees: d.donnees ? JSON.parse(d.donnees) : {}
      }))
    });
  } catch (err) {
    res.status(500).json({ error: 'Erreur dossiers commission' });
  }
});

// Enregistrer un avis sur un dossier (favorable, défavorable, réserve)
app.post('/api/commission/dossiers/:id/avis', authCommission, async (req, res) => {
  const dossierId = req.params.id;
  const { type_avis, observations } = req.body;
  if (!type_avis) return res.status(400).json({ error: 'Type d\'avis requis' });
  try {
    const conn = await mysql.createConnection(dbConfig);
    const commission_id = req.user.role_id === 7 ? 1 : 2; // Exemple d’attribution commission_id
    await conn.execute(
      `INSERT INTO avis_commissions (demande_id, commission_id, membre_rapporteur_id, type_avis, observations)
       VALUES (?, ?, ?, ?, ?)`,
      [dossierId, commission_id, req.user.id, type_avis, observations || '']
    );
    let newStatut = type_avis === 'FAVORABLE' ? 'AVIS_FAVORABLE_COMMISSION' :
                    type_avis === 'DEFAVORABLE' ? 'AVIS_DEFAVORABLE_COMMISSION' :
                    type_avis === 'RESERVE' ? 'RESERVE_COMMISSION' : 'AJOURNE';
    await conn.execute('UPDATE demandes SET statut=? WHERE id=?', [newStatut, dossierId]);
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [dossierId, 'EN_ATTENTE_AVIS_COMMISSION', newStatut, req.user.id, 'AVIS_COMMISSION', observations || type_avis]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur avis commission' });
  }
});

// Historique d’un dossier Commission/Comité
app.get('/api/commission/dossiers/:id/historique', authCommission, async (req, res) => {
  const dossierId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT action, message, date_action, statut_precedent, nouveau_statut
       FROM suivi_demandes WHERE demande_id=? ORDER BY date_action ASC`, [dossierId]
    );
    await conn.end();
    res.json({ historique: rows });
  } catch (err) {
    res.status(500).json({ error: 'Erreur historique commission' });
  }
});

//____________________Ministre_____________________
// LOGIN Ministre (role_id = 9)
app.post('/api/login/ministere', async (req, res) => {
  const { email, mot_de_passe } = req.body;
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      "SELECT * FROM utilisateurs WHERE email=? AND role_id=9 LIMIT 1", [email]
    );
    await conn.end();
    if (rows.length === 0) return res.status(401).json({ error: 'Utilisateur inconnu ou non autorisé' });
    const user = rows[0];
    const match = await bcrypt.compare(mot_de_passe, user.mot_de_passe);
    if (!match) return res.status(401).json({ error: 'Mot de passe incorrect' });
    const token = jwt.sign(
      { id: user.id, role_id: user.role_id, nom: user.nom, prenom: user.prenom, email: user.email },
      JWT_SECRET, { expiresIn: '2h' }
    );
    res.json({ token, user: { id: user.id, nom: user.nom, prenom: user.prenom, email: user.email, role_id: user.role_id } });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

//--- Dossiers à signer (statut = 'EN_ATTENTE_SIGNATURE_MINISTRE')
app.get('/api/ministere/dossiers', authMinistre, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT d.id, d.reference, u.nom AS demandeur_nom, u.prenom AS demandeur_prenom, d.statut, d.created_at, d.type, d.donnees
       FROM demandes d
       JOIN utilisateurs u ON d.utilisateur_id = u.id
       WHERE d.statut = 'EN_ATTENTE_SIGNATURE_MINISTRE'
       ORDER BY d.created_at DESC LIMIT 50`
    );
    await conn.end();
    res.json({
      dossiers: rows.map(d => ({
        ...d,
        demandeur: `${d.demandeur_nom} ${d.demandeur_prenom}`,
        donnees: d.donnees ? JSON.parse(d.donnees) : {}
      }))
    });
  } catch (err) {
    res.status(500).json({ error: 'Erreur dossiers ministre' });
  }
});

// Notifications MMI
app.get('/api/ministere/notifications', authMinistre, async (req, res) => {
  try {
    const conn = await mysql.createConnection(dbConfig);
    const [rows] = await conn.execute(
      `SELECT id, message AS title, message, created_at AS date, lu AS isNew
       FROM notifications WHERE utilisateur_id=? ORDER BY created_at DESC LIMIT 10`, [req.user.id]
    );
    await conn.end();
    res.json({ notifications: rows.map(n => ({ ...n, isNew: n.isNew === 0 })) });
  } catch (err) {
    res.status(500).json({ error: 'Erreur notifications ministre' });
  }
});

// Signature électronique et archivage
app.post('/api/ministere/dossiers/:id/signer', authMinistre, async (req, res) => {
  const dossierId = req.params.id;
  try {
    const conn = await mysql.createConnection(dbConfig);
    //------- Récupérer la demande et le demandeur
    const [[demande]] = await conn.execute('SELECT * FROM demandes WHERE id=?', [dossierId]);
    if (!demande) return res.status(404).json({ error: 'Dossier non trouvé' });

    // Créer une autorisation
    await conn.execute(
      `INSERT INTO autorisations (demande_id, numero_autorisation, type_autorisation, signataire_id, contenu_autorisation)
       VALUES (?, ?, ?, ?, ?)`,
      [
        dossierId,
        `AUT-${dossierId}-${Date.now()}`,
        demande.type,
        req.user.id,
        JSON.stringify(demande.donnees)
      ]
    );
    // Mettre à jour le statut de la demande
    await conn.execute('UPDATE demandes SET statut="CLOTUREE" WHERE id=?', [dossierId]);
    // Historique
    await conn.execute(
      `INSERT INTO suivi_demandes (demande_id, statut_precedent, nouveau_statut, utilisateur_id, action, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [dossierId, demande.statut, 'CLOTUREE', req.user.id, 'SIGNATURE_MINISTRE', 'Arrêté signé et dossier archivé']
    );
    // Notification au demandeur
    await conn.execute(
      `INSERT INTO notifications (utilisateur_id, type, message, lu, created_at)
       VALUES (?, "INFO", ?, 0, NOW())`,
      [demande.utilisateur_id, "Votre demande a été signée et l'autorisation délivrée."]
    );
    await conn.end();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Erreur lors de la signature' });
  }
});


/////////////////////////////////////////////////////////////////
// ==================== LANCEMENT DU SERVEUR ===================
/////////////////////////////////////////////////////////////////
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Serveur démarré sur le port ${PORT}`);
});

