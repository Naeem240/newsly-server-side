const express = require('express')
const cors = require('cors')
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const admin = require("firebase-admin");
const app = express();
const port = process.env.PORT || 3000;
require('dotenv').config()

// middleware
app.use(cors({
    origin: [
        'http://localhost:5173',
        'https://newsly-552bf.web.app',
    ],
    credentials: true // Allow Cookie
}));
app.use(express.json())


const serviceAccount = require("./firebase-admin-key.json");

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
});





const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.cey08bg.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

async function run() {

    try {

        const articleCollection = client.db('newspaperDB').collection('articles');
        const publisherCollection = client.db('newspaperDB').collection('publishers');
        const userCollection = client.db('newspaperDB').collection('users');

        // Custom Middleware
        const verifyFBToken = async (req, res, next) => {
            const authHeader = req.headers.authorization;
            // console.log('From MiddleWare',authHeader);
            if (!authHeader) {
                return res.status(401).send({ message: 'unauthorised access' })
            }
            const token = authHeader.split(' ')[1];
            if (!token) {
                return res.status(401).send({ message: 'unauthorized access' })
            }

            // Verify TOken
            try {
                const decoded = await admin.auth().verifyIdToken(token);
                req.decoded = decoded;
                next();
            }
            catch (err) {
                return res.status(403).send({ message: 'forbidden access' })
            }

        }




        app.get('/articles', async (req, res) => {
            const { search, publisher, tags } = req.query;

            const query = { status: "approved" };

            if (search) {
                query.title = { $regex: search, $options: 'i' }; // case-insensitive
            }

            if (publisher) {
                query.publisher = publisher;
            }

            if (tags) {
                const tagsArray = tags.split(',');
                query.tags = { $in: tagsArray };
            }

            const articles = await articleCollection
                .find(query)
                .sort({ views: -1 }) // ✅ Sort by views descending
                .toArray();

            res.send(articles);
        });


        // This is to return suggestions while typing.
        app.get('/article-suggestions', async (req, res) => {
            const { search } = req.query;

            if (!search) return res.send([]);

            const suggestions = await articleCollection
                .find({
                    status: "approved",
                    title: { $regex: search, $options: 'i' }
                })
                .project({ title: 1, image: 1 }) // only return titles & IDs
                .limit(5)
                .toArray();

            res.send(suggestions);
        });

        // GET: Count of articles by publisher
        app.get('/stats/articles-by-publisher', async (req, res) => {
            const pipeline = [
                { $match: { status: "approved" } },
                { $group: { _id: "$publisher", count: { $sum: 1 } } }
            ];

            const result = await articleCollection.aggregate(pipeline).toArray();

            res.send(result);
        });




        // GET Article By ID
        app.get('/articles/:id', verifyFBToken, async (req, res) => {
            const id = req.params.id;
            const article = await articleCollection.findOne({ _id: new ObjectId(id) });
            res.send(article);
        });

        
        app.patch('/articles/:id', async (req, res) => {
            const { id } = req.params;

            const result = await articleCollection.updateOne(
                { _id: new ObjectId(id) },
                { $inc: { views: 1 } }
            );

            res.send(result);
        });


        // GET Trending Articles
        app.get('/trending', async (req, res) => {
            const trending = await articleCollection.find({ status: "approved" })
                .sort({ views: -1 })
                .limit(6)
                .toArray();
            res.send(trending);
        });

        // GET Premium Articles
        app.get('/premium', verifyFBToken, async (req, res) => {
            const premium = await articleCollection.find({ status: "approved", isPremium: true }).toArray();
            res.send(premium);
        });

        // GET All Publishers
        app.get('/publishers', async (req, res) => {
            const publishers = await publisherCollection.find().toArray();
            res.send(publishers);
        });

        // POST: Add new publisher
        app.post('/publishers', async (req, res) => {
            const { name, logo } = req.body;

            if (!name || !logo) {
                return res.status(400).send({ message: "Name and logo are required." });
            }

            const newPublisher = {
                name,
                logo,
                createdAt: new Date(),
            };

            const result = await publisherCollection.insertOne(newPublisher);
            res.send(result);
        });


        app.get('/users', verifyFBToken, async (req, res) => {
            const email = req.query.email;

            if (email) {
                const user = await userCollection.findOne({ email });
                if (user) {
                    res.send(user);
                } else {
                    res.status(404).send({ message: 'User not found' });
                }
            } else {
                // For admin: paginated
                let page = parseInt(req.query.page) || 1;
                let limit = parseInt(req.query.limit) || 10;

                const skip = (page - 1) * limit;

                const cursor = userCollection.find().skip(skip).limit(limit);
                const users = await cursor.toArray();

                const totalUsers = await userCollection.estimatedDocumentCount();

                res.send({
                    total: totalUsers,
                    page,
                    limit,
                    totalPages: Math.ceil(totalUsers / limit),
                    users,
                });
            }
        });



        // POST new user to DB
        app.post('/users', async (req, res) => {
            const user = req.body;

            // OPTIONAL: Check if user already exists
            const exists = await userCollection.findOne({ email: user.email });
            if (exists) {
                return res.send({ message: "User already exists" });
            }

            // Insert new user with default premiumTaken null, role: "user"
            const result = await userCollection.insertOne({
                name: user.name,
                email: user.email,
                photo: user.photo,
                role: "user",
                premiumTaken: null,
            });

            res.send(result);
        });

        // PATCH: Make user admin by ID
        app.patch('/users/admin/:id', async (req, res) => {
            const id = req.params.id;

            const result = await userCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: { role: "admin" } }
            );

            res.send(result);
        });


        // PATCH user premiumTaken
        app.patch('/users/:email/premium', async (req, res) => {
            const email = req.params.email;
            const { premiumTaken } = req.body;

            const result = await userCollection.updateOne(
                { email },
                { $set: { premiumTaken } }
            );
            res.send(result);
        });



        // GET all articles with pagination
        app.get('/all-articles', verifyFBToken, async (req, res) => {
            const email = req.query.email;

            if (email) {
                const articles = await articleCollection.find({ authorEmail: email }).toArray();
                if (articles) {
                    res.send(articles);
                } else {
                    res.status(404).send({ message: 'Articles not found' });
                }
            }
            else {
                const page = parseInt(req.query.page) || 1;
                const limit = parseInt(req.query.limit) || 5;
                const skip = (page - 1) * limit;

                const articles = await articleCollection.find().skip(skip).limit(limit).toArray();
                const total = await articleCollection.estimatedDocumentCount();

                res.send({ articles, total });
            }
        });


        // ✅ AddArticle — Enforce 1 article limit for free users
        app.post('/all-articles', async (req, res) => {
            const newArticle = req.body;

            const user = await userCollection.findOne({ email: newArticle.authorEmail });

            if (!user) {
                return res.status(400).send({ allowed: false, message: "User not found." });
            }

            // Check if user is normal (premiumTaken is null)
            if (!user.premiumTaken) {
                const existingArticle = await articleCollection.findOne({ authorEmail: newArticle.authorEmail });
                if (existingArticle) {
                    return res.send({
                        allowed: false,
                        message: "Normal users can only publish 1 article. Please upgrade."
                    });
                }
            }

            const result = await articleCollection.insertOne(newArticle);
            res.send({ insertedId: result.insertedId, allowed: true });
        });

        // PATCH: Update an article by ID
        app.patch('/all-articles/:id', async (req, res) => {
            const { id } = req.params;
            const updateData = req.body;

            const result = await articleCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: updateData }
            );

            res.send(result);
        });



        // PATCH: Approve an article
        app.patch('/articles/approve/:id', async (req, res) => {
            const id = req.params.id;

            const result = await articleCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: { status: "approved", declinedReason: null } }
            );

            res.send(result);
        });

        // PATCH: Decline an article with reason
        app.patch('/articles/decline/:id', async (req, res) => {
            const id = req.params.id;
            const { reason } = req.body;

            const result = await articleCollection.updateOne(
                { _id: new ObjectId(id) },
                {
                    $set: { status: "declined", declinedReason: reason || "No reason given" },
                }
            );

            res.send(result);
        });

        // PATCH: Mark an article as premium
        app.patch('/articles/premium/:id', async (req, res) => {
            const id = req.params.id;

            const result = await articleCollection.updateOne(
                { _id: new ObjectId(id) },
                { $set: { isPremium: true } }
            );

            res.send(result);
        });

        // DELETE: Delete an article by ID
        app.delete('/articles/:id', async (req, res) => {
            const id = req.params.id;

            const result = await articleCollection.deleteOne({ _id: new ObjectId(id) });

            res.send(result);
        });

        // For ADMIN GET Statistics
        app.get('/statistics', async (req, res) => {
            const total = await userCollection.estimatedDocumentCount();
            const premium = await userCollection.countDocuments({ premiumTaken: { $ne: null } });
            const normal = total - premium;
            res.send({ total, premium, normal });
        });

        // Connect the client to the server	(optional starting in v4.7)
        // await client.connect();
        // Send a ping to confirm a successful connection
        // await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    } finally {
        // Ensures that the client will close when you finish/error
        // await client.close();
    }
}
run().catch(console.dir);


app.get('/', (req, res) => {
    res.send("NewsHub is loading")
})

app.listen(port, () => {
    console.log(`NewsHub is running at the port: ${port}`)
})