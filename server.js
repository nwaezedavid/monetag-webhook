const express = require('express');
const admin = require('firebase-admin');

const app = express();
const PORT = process.env.PORT || 8080;

// Middleware to parse request body if needed (though Monetag uses query params)
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// --- SECURITY AND CONFIGURATION ---

// IMPORTANT: Fetch the Admin SDK Service Account key from environment variables (Render Best Practice)
// The service account JSON (or base64 encoded string) will be set in the Render environment settings.
const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON ? 
    JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_JSON, 'base64').toString('ascii')) : null;

// The SECRET_KEY must be a long, complex, random string and set in Render environment settings.
const SECRET_KEY = process.env.MONETAG_SECRET; 

const APP_ID = "kkoin-tube"; // Your Firebase Project ID
const USD_PER_KKOIN = 0.0001; // 1 point = $0.0001 USD
const TARGET_PROFIT_MARGIN = 0.55; // 55%

// Initialize Firebase Admin SDK
if (serviceAccount) {
    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount)
    });
} else {
    console.error("FATAL ERROR: FIREBASE_SERVICE_ACCOUNT_JSON not found. Server will not connect to Firestore.");
}

const db = admin.firestore();

// Helper to validate the hash
function isValidPostback(incomingHash) {
    return incomingHash === SECRET_KEY;
}

// Helper to calculate the reward
function calculateReward(revenueUSD) {
    const userPayoutUSD = revenueUSD * (1 - TARGET_PROFIT_MARGIN);
    return Math.floor(userPayoutUSD / USD_PER_KKOIN);
}

// --- MONETAG POSTBACK ROUTE ---

app.get('/monetagPostback', async (req, res) => {
    // Monetag uses GET requests for postbacks
    const params = req.query;
    
    const { uid, revenue, hash } = params;

    // --- 1. Validation and Security Checks ---
    if (!uid || !revenue || !hash || !SECRET_KEY || !serviceAccount) {
        // Log setup errors to help with debugging Render configuration
        console.error('SERVER SETUP ERROR: Check environment variables or required params.', params);
        return res.status(200).send('ERROR: Server not fully configured.'); 
    }

    if (!isValidPostback(hash)) {
        console.warn(`SECURITY ALERT: Invalid hash received for UID ${uid}`);
        return res.status(200).send('ERROR: Invalid security hash.'); 
    }

    const revenueUSD = parseFloat(revenue);
    if (isNaN(revenueUSD) || revenueUSD <= 0) {
        console.warn(`Invalid revenue amount received for UID ${uid}: ${revenue}`);
        return res.status(200).send('ERROR: Invalid revenue amount.');
    }
    
    const payoutKkoin = calculateReward(revenueUSD);
    if (payoutKkoin <= 0) {
         console.warn(`Calculated payout for UID ${uid} is zero. Revenue: ${revenueUSD}`);
         return res.status(200).send('WARNING: Payout too small to process.');
    }

    // --- 2. Update User Balance in Firestore (Transaction) ---
    try {
        const userDocRef = db.doc(`artifacts/${APP_ID}/users/${uid}/user_data/${uid}`);
        
        await db.runTransaction(async (transaction) => {
            const userDoc = await transaction.get(userDocRef);

            if (!userDoc.exists) {
                console.error(`User document not found for UID: ${uid}. Cannot credit.`);
                return Promise.reject(new Error("User not found."));
            }

            const currentPoints = userDoc.data().points || 0;
            const newPoints = currentPoints + payoutKkoin;

            transaction.update(userDocRef, { 
                points: newPoints 
            });
        });

        console.log(`SUCCESS: Credited ${payoutKkoin} Kkoin to user ${uid}. Revenue: $${revenueUSD.toFixed(4)}`);
        return res.status(200).send('OK. Reward credited.');

    } catch (error) {
        console.error(`Firestore Transaction Failed for UID ${uid}:`, error);
        return res.status(200).send('ERROR: Internal server error during credit.');
    }
});

app.listen(PORT, () => {
    console.log(`Monetag Webhook listening on port ${PORT}`);
});