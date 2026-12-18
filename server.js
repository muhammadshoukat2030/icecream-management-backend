const dotenv = require('dotenv');
const path = require('path');

dotenv.config({
    path: path.join(__dirname, 'config.env')
});

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const connectDB = require('./db');

const app = express();

const frontendURL = process.env.FRONTEND_URL;

console.log("Frontend URL:", frontendURL);
const allowedOrigins = [
    "http://127.0.0.1:5501",
    "http://localhost:5501",
    frontendURL,
];

app.use(cors({

    origin: function (origin, callback) {

        if (!origin || allowedOrigins.includes(origin)) {
            callback(null, true);
        } else {
            callback(new Error("Not allowed by CORS"));
        }

    },
    credentials: true
}));


// ==============================
// BODY PARSING
// ==============================

app.use(express.json());

app.use(express.urlencoded({
    extended: true
}));


// ==============================
// COOKIE PARSER
// ==============================

app.use(cookieParser());

app.use(async (req, res, next) => {

    try {

        await connectDB();

        next();

    } catch (error) {

        console.error(
            "Database unavailable:",
            error.message
        );

        return res.status(500).json({
            success: false,
            message: "Database connection failed"
        });

    }

});


// ==============================
// PORT
// ==============================

const port = 5000;


// ==============================
// DATABASE / MODELS
// ==============================

const dbCategories = require('./categoriesSchema');
const dbProduct = require('./productsSchema');
const dbSalesman = require('./salesmanSchema');
const dbSuppliers = require('./suppliersSchema');
const dbInvoice = require('./invoiceSchema');
const dbAdmin = require('./adminSchema');

const CompanySettings = require("./companySettingsSchema");

const authController = require('./authController');
const ExpenseInvoice = require("./expenseModel");
const ExpenseProfile = require("./ExpenseProfile");


// ==============================
// DATABASE
// ==============================

// const DB = process.env.DATABASE.replace(
//     '<db_password>',
//     process.env.DATABASE_PASSWORD
// );

// mongoose.connect(DB)
//     .then(() => {
//         console.log("db connection successfully created");
//     })
//     .catch(err => {
//         console.log(err, "error");
//     });


// ============================================================
// EXPENSE PAYMENT HELPERS
//
// Payments belong directly to ExpenseInvoice.paymentHistory.
// There is NO separate payment collection here.
// ============================================================

    
function normalizePaymentHistory(paymentHistory) {

    if (paymentHistory === undefined) {
        return null;
    }

    if (!Array.isArray(paymentHistory)) {
        throw new Error(
            "Payment history must be an array."
        );
    }

    const normalizedPayments = [];
    const usedIds = new Set();

    for (const payment of paymentHistory) {

        if (
            !payment ||
            typeof payment !== "object"
        ) {
            throw new Error(
                "Invalid payment history entry."
            );
        }

        const paymentId =
            String(payment.id || "").trim();

        if (!paymentId) {
            throw new Error(
                "Every payment must have an ID."
            );
        }

        if (usedIds.has(paymentId)) {
            throw new Error(
                `Duplicate payment ID "${paymentId}" found in payment history.`
            );
        }

        usedIds.add(paymentId);

        const amount = Number(payment.amount);

        if (
            !Number.isFinite(amount) ||
            amount <= 0
        ) {
            throw new Error(
                "Payment amount must be greater than zero."
            );
        }

        const paymentDate = new Date(payment.date);

        if (Number.isNaN(paymentDate.getTime())) {
            throw new Error(
                "Invalid payment date."
            );
        }

        normalizedPayments.push({

            id: paymentId,

            amount,

            date: paymentDate,

            notes: String(
                payment.notes || ""
            ).trim()

        });
    }

    return normalizedPayments;
}


function getExpensePaymentTotal(
    expense
) {

    const paymentHistory =
        Array.isArray(
            expense?.paymentHistory
        )
            ? expense.paymentHistory
            : [];


    return paymentHistory.reduce(
        (
            total,
            payment
        ) => {

            return total +
                (
                    Number(
                        payment.amount
                    ) || 0
                );

        },
        0
    );

}


function formatExpenseWithBalance(
    expense
) {

    const plainExpense =
        typeof expense?.toObject === "function"
            ? expense.toObject()
            : {
                ...expense
            };


    const paidAmount =
        getExpensePaymentTotal(
            plainExpense
        );


    const amount =
        Number(
            plainExpense.amount
        ) || 0;


    const outstanding =
        Math.max(
            amount -
            paidAmount,
            0
        );


    return {

        ...plainExpense,

        paidAmount,

        outstanding

    };

}


// ============================================================
// CALCULATE PROFILE SUMMARY
// ============================================================

async function calculateExpenseProfileSummary(
    profileId
) {

    const profile =
        await ExpenseProfile.findById(
            profileId
        ).lean();


    if (!profile) {

        return null;

    }


    const expenseDocs =
        await ExpenseInvoice
            .find({
                profileId:
                    profile._id
            })
            .sort({
                date: -1,
                _id: -1
            })
            .lean();


    const expenses =
        expenseDocs.map(
            formatExpenseWithBalance
        );


    let totalExpenses = 0;

    let totalPaid = 0;

    let paymentCount = 0;


    const payments = [];


    for (
        const expense
        of expenses
    ) {

        totalExpenses +=
            Number(
                expense.amount
            ) || 0;


        totalPaid +=
            Number(
                expense.paidAmount
            ) || 0;


        const history =
            Array.isArray(
                expense.paymentHistory
            )
                ? expense.paymentHistory
                : [];


        paymentCount +=
            history.length;


        for (
            const payment
            of history
        ) {

            payments.push({

                id:
                    payment.id,

                profileId:
                    profile._id,

                expenseId:
                    expense.id,

                invoiceNo:
                    expense.invoiceNo,

                amount:
                    Number(
                        payment.amount
                    ) || 0,

                date:
                    payment.date,

                notes:
                    payment.notes || ""

            });

        }

    }


    payments.sort(
        (
            a,
            b
        ) => {

            return (
                new Date(b.date).getTime()
            ) -
            (
                new Date(a.date).getTime()
            );

        }
    );


    const openingBalance =
        Number(
            profile.openingBalance
        ) || 0;


    const totalOwed =
        openingBalance +
        totalExpenses;


 const outstanding =
    totalOwed - totalPaid;

    return {

        profile,

        expenses,

        payments,

       summary: {

    openingBalance,

    totalExpenses,

    totalPaid,

    totalOwed,

    outstanding,

    expenseCount:
        expenses.length,

    paymentCount

}

    };

}


// ==============================
// LOGIN
// ==============================

// Backup APIs use the same database connection, cookies and permissions.
require("./backups/routes")(app);

app.get("/", (req, res) => {

    res.json({
        message:
            "Ice Cream Management API is running"
    });

});


app.post(
    '/login',
    authController.login
);


// ============================================================
// CREATE EMPLOYEE
// ADMIN ONLY
// ============================================================

app.post(
    "/employees",
    authController.protect,
    async (req, res) => {

        try {

            const body = req.body || {};

            const name =
                String(body.name || "").trim();

            const email =
                String(body.email || "")
                    .trim()
                    .toLowerCase();

            const password =
                String(body.password || "");

            const permissions =
                body.permissions === undefined
                    ? []
                    : body.permissions;


            // ----------------------------------------
            // VALIDATE REQUIRED FIELDS
            // ----------------------------------------

            if (!name || !email || !password) {
                return res.status(400).json({
                    success: false,
                    message: "Name, email and password are required."
                });
            }


            if (name.length < 6 || name.length > 40) {
                return res.status(400).json({
                    success: false,
                    message: "Name must contain between 6 and 40 characters."
                });
            }


            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                return res.status(400).json({
                    success: false,
                    message: "Please provide a valid email address."
                });
            }


            if (password.length < 8) {
                return res.status(400).json({
                    success: false,
                    message: "Password must contain at least 8 characters."
                });
            }


            if (!Array.isArray(permissions)) {
                return res.status(400).json({
                    success: false,
                    message: "Permissions must be an array."
                });
            }


            // ----------------------------------------
            // CHECK EXISTING EMAIL
            // ----------------------------------------

            const existingUser =
                await dbAdmin.findOne({ email })
                    .select("_id");

            if (existingUser) {
                return res.status(409).json({
                    success: false,
                    message: "An account with this email already exists."
                });
            }


            // ----------------------------------------
            // CREATE EMPLOYEE
            // ----------------------------------------

            const employee = await dbAdmin.create({

                name,

                email,

                password,

                role: "employee",

                permissions

            });


            // ----------------------------------------
            // SAFE RESPONSE
            // ----------------------------------------

            return res.status(201).json({

                success: true,

                message: "Employee account created successfully.",

                employee: {
                    _id: employee._id,
                    name: employee.name,
                    email: employee.email,
                    role: employee.role,
                    permissions: employee.permissions
                }

            });

        }
        catch (error) {

            console.error(
                "Create Employee Error:",
                error
            );

            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    message: "An account with this email already exists."
                });
            }

            if (error.name === "ValidationError") {
                return res.status(400).json({
                    success: false,
                    message: error.message
                });
            }

            return res.status(500).json({
                success: false,
                message: "Failed to create employee account."
            });

        }

    }
);


// ============================================================
// GET ALL EMPLOYEES
// ADMIN ONLY
// ============================================================

app.get(
    "/employees",
    authController.protect,
    async (req, res) => {

        try {

            const employees =
                await dbAdmin
                    .find({
                        role: "employee"
                    })
                    .select(
                        "_id name email role permissions"
                    )
                    .sort({
                        name: 1
                    })
                    .lean();

            return res.status(200).json({

                success: true,

                count: employees.length,

                employees

            });

        }
        catch (error) {

            console.error(
                "Get Employees Error:",
                error
            );

            return res.status(500).json({

                success: false,

                message: "Failed to fetch employees."

            });

        }

    }
);


// ============================================================
// GET SINGLE EMPLOYEE
// ADMIN ONLY
// ============================================================

app.get(
    "/employees/:id",
    authController.protect,
    async (req, res) => {

        try {

            const employee =
                await dbAdmin
                    .findOne({
                        _id: req.params.id,
                        role: "employee"
                    })
                    .select(
                        "_id name email role permissions"
                    )
                    .lean();

            if (!employee) {
                return res.status(404).json({
                    success: false,
                    message: "Employee not found."
                });
            }

            return res.status(200).json({
                success: true,
                employee
            });

        }
        catch (error) {

            console.error(
                "Get Single Employee Error:",
                error
            );

            if (error.name === "CastError") {
                return res.status(400).json({
                    success: false,
                    message: "Invalid employee ID."
                });
            }

            return res.status(500).json({
                success: false,
                message: "Failed to fetch employee."
            });

        }

    }
);


// ============================================================
// UPDATE EMPLOYEE PERMISSIONS
// ADMIN ONLY
// ============================================================

app.patch(
    "/employees/:id/permissions",
    authController.protect,
    async (req, res) => {

        try {

            const { permissions } = req.body || {};

            // ----------------------------------------
            // VALIDATE PERMISSIONS ARRAY
            // ----------------------------------------

            if (!Array.isArray(permissions)) {
                return res.status(400).json({
                    success: false,
                    message: "Permissions must be an array."
                });
            }

            // ----------------------------------------
            // ALLOWED PERMISSIONS
            // Must match adminSchema.js
            // ----------------------------------------

            const allowedPermissions = [
                "dashboard:read",

                "categories:read",
                "categories:create",
                "categories:update",
                "categories:delete",

                "products:read",
                "products:create",
                "products:update",
                "products:delete",

                "salesmen:read",
                "salesmen:create",
                "salesmen:update",
                "salesmen:delete",

                "suppliers:read",
                "suppliers:create",
                "suppliers:update",
                "suppliers:delete",

                "invoices:read",
                "invoices:create",
                "invoices:update",

                "expenses:read",
                "expenses:create",
                "expenses:update",
                "expenses:delete",

                "expenseProfiles:read",
                "expenseProfiles:create",
                "expenseProfiles:update",
                "expenseProfiles:delete",

                "expensePayments:read",
                "expensePayments:create",
                "expensePayments:update",
                "expensePayments:delete"
            ];

            // ----------------------------------------
            // REJECT UNKNOWN PERMISSIONS
            // ----------------------------------------

            const invalidPermissions =
                permissions.filter(permission =>
                    typeof permission !== "string" ||
                    !allowedPermissions.includes(permission)
                );

            if (invalidPermissions.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "One or more permissions are invalid.",
                    invalidPermissions
                });
            }

            // Remove duplicate permissions.
            const uniquePermissions = [
                ...new Set(permissions)
            ];

            // ----------------------------------------
            // UPDATE EMPLOYEE
            // ----------------------------------------

            const employee =
                await dbAdmin.findOneAndUpdate(

                    {
                        _id: req.params.id,
                        role: "employee"
                    },

                    {
                        $set: {
                            permissions: uniquePermissions
                        }
                    },

                    {
                        new: true,
                        runValidators: true
                    }

                ).select(
                    "_id name email role permissions"
                );

            if (!employee) {
                return res.status(404).json({
                    success: false,
                    message: "Employee not found."
                });
            }

            return res.status(200).json({

                success: true,

                message: "Employee permissions updated successfully.",

                employee

            });

        }
        catch (error) {

            console.error(
                "Update Employee Permissions Error:",
                error
            );

            if (error.name === "CastError") {
                return res.status(400).json({
                    success: false,
                    message: "Invalid employee ID."
                });
            }

            return res.status(500).json({
                success: false,
                message: "Failed to update employee permissions."
            });

        }

    }
);


// DONE
app.post(
    '/categories',
    authController.protect,
    async (req, res) => {

        const categories = req.body;

        console.log(req.body);

        await dbCategories.insertMany(
            categories
        );

        res.status(200).json({

            status: 'success',

            message:
                'categories updated successfully'

        });

    }
);


// DONE
app.get(
    '/categories',
    authController.protect,
    async (req, res) => {



        const allCategories =
            await dbCategories.find();

        console.log(allCategories);

        res.status(200).json({

            status: 'success',

            data: allCategories

        });

    }
);


// DONE
app.post(
    "/products",
    authController.protect,
    async (req, res) => {

        try {

            const products = req.body;

            console.log(req.body);


            // ==============================
            // VALIDATE
            // ==============================

            if (
                !Array.isArray(products) ||
                products.length === 0
            ) {

                return res.status(400).json({

                    status: "error",

                    message:
                        "Products array is required"

                });

            }


            // ==============================
            // INSERT PRODUCTS FIRST
            // ==============================

            const insertedProducts =
                await dbProduct.insertMany(
                    products
                );


            // ==============================
            // UPDATE CATEGORY COUNTS
            // ==============================

            for (
                const product
                of products
            ) {

                const category =
                    product.category;

                const company =
                    product.company;


                console.log(
                    "Category:",
                    category,
                    "Company:",
                    company
                );


                // --------------------------
                // CATEGORY
                // --------------------------

                if (category) {

                    const categoryResult =
                        await dbCategories.findOneAndUpdate(

                            {
                                name:
                                    category
                            },

                            {
                                $inc: {
                                    totalProducts: 1
                                }
                            },

                            {
                                new: true
                            }

                        );


                    if (!categoryResult) {

                        console.log(
                            "Category not found:",
                            category
                        );

                    }

                }


                // --------------------------
                // SUPPLIER
                // --------------------------

                if (company) {

                    const supplierResult =
                        await dbSuppliers.findOneAndUpdate(

                            {
                                companyName:
                                    company
                            },

                            {
                                $inc: {
                                    totalProducts: 1
                                }
                            },

                            {
                                new: true
                            }

                        );


                    if (!supplierResult) {

                        console.log(
                            "Supplier not found:",
                            company
                        );

                    }

                }

            }


            // ==============================
            // RESPONSE
            // ==============================

            return res.status(201).json({

                status:
                    "success",

                message:
                    "Products added successfully",

                data:
                    insertedProducts

            });

        }
        catch (error) {

            console.error(
                "Error adding products:",
                error
            );

            return res.status(500).json({

                status:
                    "error",

                message:
                    "Failed to add products",

                error:
                    error.message

            });

        }

    }
);


// DONE
app.get(
    '/products',
    authController.protect,
    async (req, res) => {

        const products =
            await dbProduct
                .find()
                .sort({
                    id: 1
                });

        res.status(200).json({

            status: 'success',

            products

        });

    }
);


// Add salesman
app.post(
    '/salesmen',
    authController.protect,
    async (req, res) => {

        console.log(req.body);

        const newSaleman =
            await dbSalesman.insertOne(
                req.body
            );

        res.send(
            newSaleman
        );

    }
);


// salesman delete
app.delete(
    "/salesmen/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            const salesman =
                await dbSalesman.findOneAndDelete({
                    id
                });


            if (!salesman) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Salesman not found"

                });

            }


            res.json({

                success:
                    true,

                message:
                    "Salesman deleted successfully"

            });

        }
        catch (error) {

            console.error(error);

            res.status(500).json({

                success:
                    false,

                message:
                    "Server error"

            });

        }

    }
);


// salesman update
app.put(
    "/salesmen/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                req.params.id;

            console.log(
                "id:" +
                id,
                typeof(
                    req.body.Adress
                )
            );

            console.log(id);


            const salesman =
                await dbSalesman.findOneAndUpdate(

                    {
                        id:
                            id
                    },

                    {

                        name:
                            req.body.name,

                        phone:
                            req.body.phone,

                        address:
                            req.body.Adress,

                        status:
                            req.body.status,

                        route:
                            req.body.route,

                        outstandingBalance:
                            req.body.outstandingBalance,

                        cnic:
                            req.body.cnic,

                        email:
                            req.body.email,

                        dateOfBirth:
                            req.body.dateOfBirth,

                        photo:
                            req.body.photo

                    },

                    {
                        new: true,
                        runValidators: true
                    }

                );


            if (!salesman) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Salesman not found"

                });

            }


            res.json({

                success:
                    true,

                message:
                    "Salesman updated successfully",

                salesman:
                    salesman

            });

        }
        catch (error) {

            console.error(error);

            res.status(500).json({

                success:
                    false,

                message:
                    error.message

            });

        }

    }
);


// All Salesmen
app.get(
    '/Allsalesmen',
    authController.protect,
    async (req, res) => {

        const allSalesMen =
            await dbSalesman.find();


        const now =
            new Date();


        const pakistanDate =
            new Intl.DateTimeFormat(
                "en-CA",
                {
                    timeZone:
                        "Asia/Karachi"
                }
            ).format(now);


        const startOfToday =
            new Date(
                `${pakistanDate}T00:00:00+05:00`
            );


        const startOfTomorrow =
            new Date(
                `${pakistanDate}T00:00:00+05:00`
            );


        startOfTomorrow.setDate(
            startOfTomorrow.getDate() + 1
        );


        const todayInvoicesCount =
            await dbInvoice.countDocuments({

                type:
                    "salesman",

                date: {

                    $gte:
                        startOfToday,

                    $lt:
                        startOfTomorrow

                }

            });


        res.status(200).json({

            status:
                'Success',

            data:
                allSalesMen,

            todayDeliveries:
                todayInvoicesCount

        });

    }
);


app.get(
    "/oneSalesman",
    authController.protect,
    async (req, res) => {


        const id =
            Number(
                req.query.id
            );


        const salesman =
            await dbSalesman.findOne({

                id:
                    id

            });


        const invoices =
            await dbInvoice.find({

                type:
                    "salesman",

                partyId:
                    id

            })
            .sort({
                date:
                    -1
            });


        const summary =
            invoices.map(
                inv => ({

                    invoiceId:
                        inv.id,

                    invoiceNo:
                        "INV-" +
                        inv.id,

                    date:
                        inv.date,

                    totalItems:
                        inv.items.length,

                    amount:
                        inv.subtotal,

                    commission:
                        inv.commission,

                    cash:
                        inv.cash,

                    balance:
                        inv.balance,

                    totalQuantity:
                        inv.items.reduce(
                            (
                                sum,
                                item
                            ) =>
                                sum +
                                item.quantity,
                            0
                        )

                })
            );


        const stats = {

            outstandingBalance:
                salesman.outStandingBalance ||
                0,

            todayIssued:
                invoices.reduce(
                    (
                        sum,
                        i
                    ) =>
                        sum +
                        i.subtotal,
                    0
                ),

            totalInvoices:
                invoices.length,

            totalPayments:
                invoices.reduce(
                    (
                        sum,
                        i
                    ) =>
                        sum +
                        i.cash,
                    0
                )

        };


        res.json({

            salesman,

            stats,

            summary

        });

    }
);


// add supplier
app.post(
    "/suppliers",
    authController.protect,
    async (req, res) => {

        try {

            const supplier =
                await dbSuppliers.insertOne(
                    req.body
                );

            res.json(
                supplier
            );

        }
        catch (err) {

            res.status(500).json({

                error:
                    err.message

            });

        }

    }
);


// suppliers list
app.get(
    "/suppliers",
    authController.protect,
    async (req, res) => {

        try {

            const suppliers =
                await dbSuppliers.find();

            res.json(
                suppliers
            );

        }
        catch (err) {

            res.status(500).json({

                error:
                    err.message

            });

        }

    }
);


// =========================================================
// GET INVOICES
// Initial load + lightweight refresh
// =========================================================

app.get(
    "/invoices",
    authController.protect,
    async (req, res) => {

        try {

            const {
                limit,
                since
            } =
                req.query;


            const query = {};


            if (since) {

                const sinceDate =
                    new Date(
                        since
                    );


                if (
                    Number.isNaN(
                        sinceDate.getTime()
                    )
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Invalid since date."

                    });

                }


                query.date = {

                    $gt:
                        sinceDate

                };

            }


            let invoiceQuery =
                dbInvoice
                    .find(query)
                    .sort({

                        date:
                            -1,

                        id:
                            -1

                    });


            if (limit) {

                const parsedLimit =
                    Number(
                        limit
                    );


                if (
                    !Number.isInteger(
                        parsedLimit
                    ) ||
                    parsedLimit < 1
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "limit must be a positive integer."

                    });

                }


                invoiceQuery =
                    invoiceQuery.limit(
                        parsedLimit
                    );

            }


            const invoices =
                await invoiceQuery;


            return res.status(200).json({

                success:
                    true,

                count:
                    invoices.length,

                invoices

            });

        }
        catch (error) {

            console.error(
                "Get invoices error:",
                error
            );


            return res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch invoices."

            });

        }

    }
);


// upload invoice
app.post(
    "/invoices",
    authController.protect,
    async (req, res) => {

        try {

            const invoice =
                req.body;


            console.log(
                "Invoice:",
                invoice
            );


            if (
                !invoice.items ||
                invoice.items.length === 0
            ) {

                return res.status(400).json({

                    message:
                        "Invoice must contain products."

                });

            }


            if (
                invoice.type === "salesman" ||
                invoice.type === "supplier"
            ) {

                const invoiceNo =
                    Number(
                        invoice.invoiceNo
                    );


                if (
                    !Number.isInteger(
                        invoiceNo
                    ) ||
                    invoiceNo < 1
                ) {

                    return res.status(
                        400
                    ).json({

                        success:
                            false,

                        message:
                            invoice.type === "supplier"
                                ? "Purchase invoice number must be a positive integer."
                                : "Issue Stock invoice number must be a positive integer."

                    });

                }


                invoice.invoiceNo =
                    invoiceNo;


                const existingInvoice =
                    await dbInvoice.findOne({

                        id:
                            Number(
                                invoice.id
                            )

                    });


                if (
                    existingInvoice
                ) {

                    if (
                        existingInvoice.type ===
                            invoice.type &&

                        Number(
                            existingInvoice.invoiceNo
                        ) ===
                        invoiceNo
                    ) {

                        return res.status(
                            200
                        ).json({

                            success:
                                true,

                            alreadyExists:
                                true,

                            message:
                                "Invoice already exists."

                        });

                    }


                    return res.status(
                        409
                    ).json({

                        success:
                            false,

                        message:
                            "Invoice ID already exists with different invoice data."

                    });

                }


                const duplicateInvoice =
                    await dbInvoice.findOne({

                        type:
                            invoice.type,

                        invoiceNo:
                            invoiceNo

                    });


                if (
                    duplicateInvoice
                ) {

                    return res.status(
                        409
                    ).json({

                        success:
                            false,

                        message:
                            invoice.type === "supplier"
                                ? `Purchase invoice number ${invoiceNo} already exists.`
                                : `Issue Stock invoice number ${invoiceNo} already exists.`

                    });

                }

            }


            for (
                const item
                of invoice.items
            ) {

                const product =
                    await dbProduct.findOne({

                        id:
                            Number(
                                item.productId
                            )

                    });


                if (
                    !product
                ) {

                    return res.status(
                        404
                    ).json({

                        message:
                            `Product ${item.productName} not found.`

                    });

                }


                const quantity =
                    Number(
                        item.quantity
                    ) || 0;


                const returnedQuantity =
                    Number(
                        item.returnedQuantity ||
                        item.returnQuantity
                    ) || 0;


                if (
                    quantity < 1
                ) {

                    return res.status(
                        400
                    ).json({

                        message:
                            `${item.productName}: quantity must be at least 1.`

                    });

                }


                if (
                    returnedQuantity < 0
                ) {

                    return res.status(
                        400
                    ).json({

                        message:
                            `${item.productName}: return quantity cannot be negative.`

                    });

                }


                if (
                    returnedQuantity >
                    quantity
                ) {

                    return res.status(
                        400
                    ).json({

                        message:
                            `${item.productName}: return quantity cannot be greater than quantity.`

                    });

                }


                if (
                    invoice.type ===
                    "salesman"
                ) {

                    const netQuantity =
                        quantity -
                        returnedQuantity;


                    if (
                        Number(
                            product.qunatity
                        ) <
                        netQuantity
                    ) {

                        return res.status(
                            400
                        ).json({

                            message:
                                `${product.name}: only ${product.qunatity} units available.`

                        });

                    }

                }

            }


            for (
                const item
                of invoice.items
            ) {

                const quantity =
                    Number(
                        item.quantity
                    ) || 0;


                const returnedQuantity =
                    Number(
                        item.returnedQuantity ||
                        item.returnQuantity
                    ) || 0;


                if (
                    invoice.type ===
                    "salesman"
                ) {

                    const netQuantity =
                        quantity -
                        returnedQuantity;


                    await dbProduct.updateOne(

                        {
                            id:
                                Number(
                                    item.productId
                                )
                        },

                        {
                            $inc: {

                                qunatity:
                                    -netQuantity

                            }

                        }

                    );

                }
                else if (
                    invoice.type ===
                    "supplier"
                ) {

                    const netQuantity =
                        quantity -
                        returnedQuantity;


                    await dbProduct.updateOne(

                        {
                            id:
                                Number(
                                    item.productId
                                )
                        },

                        {

                            $inc: {

                                qunatity:
                                    netQuantity

                            },

                            $set: {

                                lastPurchase:
                                    new Date()
                                        .toISOString()

                            }

                        }

                    );

                }

            }


            console.log(
                invoice
            );


            await dbInvoice.insertOne(
                invoice
            );


            if (
                invoice.type ===
                "salesman"
            ) {

                const updatedSalesman =
                    await dbSalesman.findOneAndUpdate(

                        {
                            id:
                                Number(
                                    invoice.partyId
                                )
                        },

                        {

                            $set: {

                                outstandingBalance:
                                    Number(
                                        invoice.balance
                                    )

                            }

                        },

                        {
                            new: true
                        }

                    );


                console.log(
                    "Updated salesman:",
                    updatedSalesman
                );

            }


            if (
                invoice.type ===
                "supplier"
            ) {

                const updatedSupplier =
                    await dbSuppliers.findOneAndUpdate(

                        {
                            id:
                                Number(
                                    invoice.partyId
                                )
                        },

                        {

                            $set: {

                                outstandingBalance:
                                    Number(
                                        invoice.balance
                                    )

                            }

                        },

                        {
                            new: true
                        }

                    );


                await dbSuppliers.findOneAndUpdate(

                    {
                        companyName:
                            invoice.partyName
                    },

                    {

                        $inc: {

                            monthlyPurchases:
                                +invoice.netTotal

                        }

                    }

                );

            }


            if (
                invoice.type ===
                "supplier"
            ) {

                await dbSuppliers.findOneAndUpdate(

                    {
                        id:
                            invoice.partyId
                    },

                    {

                        $set: {

                            lastPayment: {

                                amount:
                                    Number(
                                        invoice.netTotal ||
                                        0
                                    ),

                                date:
                                    new Date(
                                        invoice.date
                                    ).toISOString()

                            }

                        }

                    }

                );

            }


            res.status(
                201
            ).json({

                success:
                    true,

                message:
                    "Invoice created successfully."

            });

        }
        catch (error) {

            console.error(
                "Invoice creation error:",
                error
            );


            if (
                error?.code ===
                11000
            ) {

                const duplicateType =
                    error?.keyValue?.type;


                if (
                    duplicateType ===
                    "supplier"
                ) {

                    return res.status(
                        409
                    ).json({

                        success:
                            false,

                        message:
                            "Purchase invoice number already exists."

                    });

                }


                if (
                    duplicateType ===
                    "salesman"
                ) {

                    return res.status(
                        409
                    ).json({

                        success:
                            false,

                        message:
                            "Issue Stock invoice number already exists."

                    });

                }


                return res.status(
                    409
                ).json({

                    success:
                        false,

                    message:
                        "Invoice already exists."

                });

            }


            res.status(
                500
            ).json({

                success:
                    false,

                message:
                    "Failed to create invoice."

            });

        }

    }
);


// getting invoice when someone clicks on the table from frontend
app.get(
    "/invoice/:id",
    authController.protect,
    async (req, res) => {

        const invoice =
            await dbInvoice.findOne({

                id:
                    Number(
                        req.params.id
                    )

            });


        if (
            !invoice
        ) {

            return res.status(404)
                .json({

                    message:
                        "Invoice not found"

                });

        }


        res.json(
            invoice
        );

    }
);


// ================= UPDATE CATEGORY =================

app.put(
    "/categories/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            const {
                name,
                Description
            } =
                req.body;


            if (
                !name ||
                name.trim() === ""
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Category name is required"

                });

            }


            const updatedCategory =
                await dbCategories.findOneAndUpdate(

                    {
                        id:
                            id
                    },

                    {

                        name:
                            name.trim(),

                        Description:
                            Description ||
                            ""

                    },

                    {

                        new: true,

                        runValidators:
                            true

                    }

                );


            if (
                !updatedCategory
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Category not found"

                });

            }


            res.status(200).json({

                success:
                    true,

                message:
                    "Category updated successfully",

                data:
                    updatedCategory

            });

        }
        catch (error) {

            console.error(
                "Update Error:",
                error
            );


            if (
                error.code ===
                11000
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Category name already exists"

                });

            }


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to update category",

                error:
                    error.message

            });

        }

    }
);


// ================= DELETE CATEGORY =================

app.delete(
    "/categories/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            const deletedCategory =
                await dbCategories.findOneAndDelete({

                    id:
                        id

                });


            if (
                !deletedCategory
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Category not found"

                });

            }


            res.status(200).json({

                success:
                    true,

                message:
                    "Category deleted successfully",

                data:
                    deletedCategory

            });

        }
        catch (error) {

            console.error(
                "Delete Error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to delete category",

                error:
                    error.message

            });

        }

    }
);


// ===========================================================
// UPDATE PRODUCT
// ===========================================================

app.put(
    "/products/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            const {
                name,
                company,
                purchasePrice,
                salePrice,
                category,
                description
            } =
                req.body;


            if (
                !name ||
                name.trim() === ""
            ) {

                return res.status(400).json({

                    status:
                        "error",

                    message:
                        "Product name is required"

                });

            }


            const findProduct =
                await dbProduct.findOne({

                    id:
                        id

                });


            if (
                findProduct.category !==
                category
            ) {

                await dbCategories.findOneAndUpdate(

                    {
                        name:
                            findProduct.category
                    },

                    {

                        $inc: {

                            totalProducts:
                                -1

                        }

                    }

                );


                await dbCategories.findOneAndUpdate(

                    {
                        name:
                            category
                    },

                    {

                        $inc: {

                            totalProducts:
                                +1

                        }

                    }

                );

            }


            if (
                findProduct.company !==
                company
            ) {

                await dbSuppliers.findOneAndUpdate(

                    {
                        name:
                            company
                    },

                    {

                        $inc: {

                            totalProducts:
                                +1

                        }

                    }

                );


                await dbSuppliers.findOneAndUpdate(

                    {
                        name:
                            findProduct.company
                    },

                    {

                        $inc: {

                            totalProducts:
                                -1

                        }

                    }

                );

            }


            const updatedProduct =
                await dbProduct.findOneAndUpdate(

                    {
                        id:
                            id
                    },

                    {

                        name:
                            name.trim(),

                        company:
                            company,

                        purchasePrice:
                            Number(
                                purchasePrice
                            ),

                        salePrice:
                            Number(
                                salePrice
                            ),

                        category:
                            category,

                        description:
                            description ||
                            ""

                    },

                    {

                        new: true,

                        runValidators:
                            true

                    }

                );


            if (
                !updatedProduct
            ) {

                return res.status(404).json({

                    status:
                        "error",

                    message:
                        "Product not found"

                });

            }


            res.status(200).json({

                status:
                    "success",

                message:
                    "Product updated successfully",

                data:
                    updatedProduct

            });

        }
        catch (error) {

            console.error(
                "Update Product Error:",
                error
            );


            res.status(500).json({

                status:
                    "error",

                message:
                    "Failed to update product",

                error:
                    error.message

            });

        }

    }
);


// ===========================================================
// DELETE PRODUCT
// ===========================================================

app.delete(
    "/products/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            const deletedProduct =
                await dbProduct.findOneAndDelete({

                    id:
                        id

                });


            if (
                !deletedProduct
            ) {

                return res.status(404).json({

                    status:
                        "error",

                    message:
                        "Product not found"

                });

            }


            const find =
                deletedProduct.category;


            await dbCategories.updateMany(
                {
                    name:
                        find
                },
                {
                    $inc: {
                        totalProducts:
                            -1
                    }
                }
            );


            res.status(200).json({

                status:
                    "success",

                message:
                    "Product deleted successfully",

                data:
                    deletedProduct

            });

        }
        catch (error) {

            console.error(
                "Delete Product Error:",
                error
            );


            res.status(500).json({

                status:
                    "error",

                message:
                    "Failed to delete product",

                error:
                    error.message

            });

        }

    }
);


// for total today purchase,today issued and last payment
app.get(
    "/summary",
    authController.protect,
    async (req, res) => {

        console.log(
            req.query.id
        );


        const id =
            Number(
                req.query.id
            );


        console.log(
            typeof(
                req.query.id
            )
        );


        const startOfToday =
            new Date();


        startOfToday.setHours(
            0,
            0,
            0,
            0
        );


        const startOfTomorrow =
            new Date(
                startOfToday
            );


        startOfTomorrow.setDate(
            startOfTomorrow.getDate() + 1
        );


        const todayInvoices =
            await dbInvoice.find({

                partyId:
                    id,

                date: {

                    $gte:
                        startOfToday,

                    $lte:
                        startOfTomorrow

                }

            }).sort({
                date:
                    -1
            });


        let todayIssued =
            0;


        if (
            todayInvoices.length === 0
        ) {

            return res.status(404).json({

                success:
                    false,

                message:
                    "no invoices for today",

                todayIssued:
                    todayIssued,

                todayInvoices:
                    [],

                todayInvoiceLength:
                    0

            });

        }


        console.log(
            todayInvoices
        );


        todayInvoices.forEach(
            (
                invoice
            ) => {

                todayIssued =
                    invoice.netTotal +
                    todayIssued;

            }
        );


        res.status(200).json({

            status:
                "success",

            todayInvoices:
                todayInvoices,

            todayIssued:
                todayIssued,

            todayInvoiceLength:
                todayInvoices.length

        });

    }
);


app.put(
    "/invoice/:id/update-last",
    authController.protect,
    async (req, res) => {

        try {

            const invoiceId =
                Number(
                    req.params.id
                );


            const {
                items,
                cash
            } =
                req.body;


            const invoice =
                await dbInvoice.findOne({

                    id:
                        invoiceId

                });


            if (
                !invoice
            ) {

                return res.status(404).json({

                    message:
                        "Invoice not found"

                });

            }


            if (
                invoice.type !== "salesman" &&
                invoice.type !== "supplier"
            ) {

                return res.status(400).json({

                    message:
                        "Only salesman or supplier invoices can be edited"

                });

            }


            const latestInvoice =
                await dbInvoice
                    .findOne({

                        type:
                            invoice.type,

                        partyId:
                            Number(
                                invoice.partyId
                            )

                    })
                    .sort({

                        date:
                            -1,

                        id:
                            -1

                    });


            if (
                !latestInvoice
            ) {

                return res.status(404).json({

                    message:
                        "Latest invoice not found"

                });

            }


            if (
                Number(
                    latestInvoice.id
                ) !==
                Number(
                    invoice.id
                )
            ) {

                return res.status(400).json({

                    message:
                        "Only the most recent invoice can be edited"

                });

            }


            const newCash =
                Math.max(
                    Number(cash || 0),
                    0
                );


            let subtotal =
                0;


            let nonCommissionableAmount =
                0;


            const oldItems =
                Array.isArray(
                    invoice.items
                )
                    ? invoice.items
                    : [];


            const submittedItems =
                Array.isArray(
                    items
                )
                    ? items
                    : [];


            const updatedItems =
                oldItems.map(
                    (
                        oldItem
                    ) => {

                        const submittedItem =
                            submittedItems.find(
                                item =>
                                    Number(
                                        item.productId
                                    ) ===
                                    Number(
                                        oldItem.productId
                                    )
                            );


                        let returnQuantity =
                            Number(
                                submittedItem?.returnQuantity ??
                                oldItem.returnQuantity ??
                                0
                            );


                        const quantity =
                            Number(
                                oldItem.quantity ||
                                0
                            );


                        if (
                            returnQuantity < 0
                        ) {

                            returnQuantity =
                                0;

                        }


                        if (
                            returnQuantity >
                            quantity
                        ) {

                            returnQuantity =
                                quantity;

                        }


                        const netQuantity =
                            quantity -
                            returnQuantity;


                        const price =
                            Number(
                                oldItem.price ||
                                0
                            );


                        const amount =
                            netQuantity *
                            price;


                        subtotal +=
                            amount;


                        if (
                            oldItem.commissionApplicable ===
                            "no"
                        ) {

                            nonCommissionableAmount +=
                                amount;

                        }


                        return {

                            productId:
                                oldItem.productId,

                            productName:
                                oldItem.productName,

                            quantity:
                                quantity,

                            price:
                                price,

                            returnQuantity:
                                returnQuantity,

                            amount:
                                amount,

                            commissionApplicable:
                                oldItem.commissionApplicable

                        };

                    }
                );


            const commissionableAmount =
                Math.max(
                    subtotal -
                    nonCommissionableAmount,
                    0
                );


            const commission =
                commissionableAmount *
                Number(
                    invoice.dynamicComission
                );


            const discount =
                Number(
                    invoice.discount ||
                    0
                );


            const netTotal =
                subtotal -
                commission -
                discount;


            const currentBill =
                netTotal -
                newCash;


            const arrears =
                Number(
                    invoice.arrears ||
                    0
                );


            const balance =
                currentBill +
                arrears;


            const stockOperations =
                [];


            for (
                const updatedItem
                of updatedItems
            ) {

                const oldItem =
                    oldItems.find(
                        item =>
                            Number(
                                item.productId
                            ) ===
                            Number(
                                updatedItem.productId
                            )
                    );


                const product =
                    await dbProduct.findOne({

                        id:
                            updatedItem.productId

                    });


                if (
                    !product
                ) {

                    console.log(
                        "Product not found:",
                        updatedItem.productId
                    );

                    continue;

                }


                const oldReturn =
                    Number(
                        oldItem?.returnQuantity ||
                        0
                    );


                const newReturn =
                    Number(
                        updatedItem.returnQuantity ||
                        0
                    );


                let stockDifference;


                console.log(
                    invoice.type
                );


                if (
                    invoice.type === "supplier"
                ) {

                    stockDifference =
                        oldReturn -
                        newReturn;

                }
                else {

                    stockDifference =
                        newReturn -
                        oldReturn;

                }


                stockOperations.push({

                    productId:
                        updatedItem.productId,

                    oldReturn:
                        oldReturn,

                    newReturn:
                        newReturn,

                    stockDifference:
                        stockDifference,

                    availableQuantity:
                        Number(
                            product.qunatity ||
                            0
                        ),

                    productName:
                        product.name ||
                        updatedItem.productName ||
                        String(
                            updatedItem.productId
                        )

                });

            }


            for (
                const operation
                of stockOperations
            ) {

                if (
                    operation.stockDifference < 0
                ) {

                    const requiredQuantity =
                        Math.abs(
                            operation.stockDifference
                        );


                    if (
                        operation.availableQuantity <
                        requiredQuantity
                    ) {

                        return res.status(400).json({

                            message:
                                `Available quantity is less than your return for product "${operation.productName}". Available quantity: ${operation.availableQuantity}, required quantity: ${requiredQuantity}.`

                        });

                    }

                }

            }


            const appliedStockOperations =
                [];


            try {

                for (
                    const operation
                    of stockOperations
                ) {

                    let updatedProduct;


                    if (
                        operation.stockDifference < 0
                    ) {

                        const requiredQuantity =
                            Math.abs(
                                operation.stockDifference
                            );


                        updatedProduct =
                            await dbProduct.findOneAndUpdate(

                                {

                                    id:
                                        operation.productId,

                                    qunatity: {

                                        $gte:
                                            requiredQuantity

                                    }

                                },

                                {

                                    $inc: {

                                        qunatity:
                                            operation.stockDifference

                                    },

                                    $set: {

                                        lastReturn:
                                            operation.newReturn

                                    }

                                },

                                {
                                    new: true
                                }

                            );

                    }
                    else if (
                        operation.stockDifference > 0
                    ) {

                        updatedProduct =
                            await dbProduct.findOneAndUpdate(

                                {

                                    id:
                                        operation.productId

                                },

                                {

                                    $inc: {

                                        qunatity:
                                            operation.stockDifference

                                    },

                                    $set: {

                                        lastReturn:
                                            operation.newReturn

                                    }

                                },

                                {
                                    new: true
                                }

                            );

                    }
                    else {

                        updatedProduct =
                            await dbProduct.findOneAndUpdate(

                                {

                                    id:
                                        operation.productId

                                },

                                {

                                    $set: {

                                        lastReturn:
                                            operation.newReturn

                                    }

                                },

                                {
                                    new: true
                                }

                            );

                    }


                    if (
                        !updatedProduct
                    ) {

                        throw new Error(
                            `Unable to update stock for product ${operation.productId}. Available quantity may have changed.`
                        );

                    }


                    appliedStockOperations.push(
                        operation
                    );

                }

            }
            catch (
                stockError
            ) {

                for (
                    const operation
                    of appliedStockOperations
                ) {

                    try {

                        await dbProduct.findOneAndUpdate(

                            {

                                id:
                                    operation.productId

                            },

                            {

                                $inc: {

                                    qunatity:
                                        -operation.stockDifference

                                },

                                $set: {

                                    lastReturn:
                                        operation.oldReturn

                                }

                            }

                        );

                    }
                    catch (
                        rollbackError
                    ) {

                        console.error(
                            "Stock rollback error:",
                            rollbackError
                        );

                    }

                }


                throw stockError;

            }


            invoice.items =
                updatedItems;


            invoice.subtotal =
                subtotal;


            invoice.commission =
                commission;


            invoice.discount =
                discount;


            invoice.netTotal =
                netTotal;


            invoice.cash =
                newCash;


            invoice.balance =
                balance;


            invoice.arrears =
                arrears;


            try {

                await invoice.save();

            }
            catch (
                invoiceSaveError
            ) {

                for (
                    const operation
                    of stockOperations
                ) {

                    try {

                        await dbProduct.findOneAndUpdate(

                            {

                                id:
                                    operation.productId

                            },

                            {

                                $inc: {

                                    qunatity:
                                        -operation.stockDifference

                                },

                                $set: {

                                    lastReturn:
                                        operation.oldReturn

                                }

                            }

                        );

                    }
                    catch (
                        rollbackError
                    ) {

                        console.error(
                            "Stock rollback after invoice save failure:",
                            rollbackError
                        );

                    }

                }


                throw invoiceSaveError;

            }


            if (
                invoice.type === "salesman"
            ) {

                const updatedSalesman =
                    await dbSalesman.findOneAndUpdate(

                        {

                            id:
                                Number(
                                    invoice.partyId
                                )

                        },

                        {

                            $set: {

                                outstandingBalance:
                                    Number(
                                        invoice.balance
                                    )

                            }

                        },

                        {
                            new: true
                        }

                    );


                console.log(
                    "Updated salesman:",
                    updatedSalesman
                );

            }


            if (
                invoice.type === "supplier"
            ) {

                const updatedSupplier =
                    await dbSuppliers.findOneAndUpdate(

                        {

                            id:
                                Number(
                                    invoice.partyId
                                )

                        },

                        {

                            $set: {

                                outstandingBalance:
                                    Number(
                                        invoice.balance
                                    )

                            }

                        },

                        {
                            new: true
                        }

                    );


                console.log(
                    "Updated supplier:",
                    updatedSupplier
                );


                console.log(
                    "invoice:",
                    invoice.dynamicComission
                );


                console.log(
                    "latestInvoice",
                    latestInvoice.dynamicComission
                );

            }


            return res.json({

                message:
                    "Invoice updated successfully",

                invoice

            });

        }
        catch (error) {

            console.error(
                "Update invoice error:",
                error
            );


            return res.status(500).json({

                message:
                    "Unable to update invoice",

                error:
                    error.message

            });

        }

    }
);


app.get(
    "/salesman/:salesmanId/latest-invoice",
    authController.protect,
    async (req, res) => {

        try {

            const partyId =
                Number(
                    req.params.salesmanId
                );


            const type =
                req.query.type;


            if (
                ![
                    "salesman",
                    "supplier"
                ].includes(type)
            ) {

                return res.status(400).json({

                    message:
                        "Invalid party type"

                });

            }


            const latestInvoice =
                await dbInvoice
                    .findOne({

                        type:
                            type,

                        partyId:
                            partyId

                    })
                    .sort({

                        date:
                            -1,

                        id:
                            -1

                    });


            if (
                !latestInvoice
            ) {

                return res.status(404).json({

                    message:
                        `No invoice found for this ${type}`

                });

            }


            res.json(
                latestInvoice
            );

        }
        catch (error) {

            console.error(
                "Latest invoice error:",
                error
            );


            res.status(500).json({

                message:
                    "Unable to fetch latest invoice"

            });

        }

    }
);


app.get(
    "/suppliers/recent-invoices",
    authController.protect,
    async (req, res) => {

        try {

            console.log(
                req.query.id
            );


            const invoices =
                await dbInvoice.find({

                    type:
                        "supplier",

                    partyId:
                        Number(
                            req.query.id
                        )

                })
                .sort({
                    date:
                        -1
                })
                .limit(3);


            const products =
                await dbProduct.find({

                    company:
                        invoices[0]?.partyName

                })
                .sort({
                    id:
                        1
                })
                .limit(10);


            console.log(
                products
            );


            res.json({

                status:
                    "success",

                invoices,

                products

            });

        }
        catch (err) {

            console.error(err);

            res.status(500).json({

                status:
                    "error",

                message:
                    "Failed to fetch invoices"

            });

        }

    }
);


// ================= UPDATE SUPPLIER =================

app.patch(
    "/suppliers/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            if (
                isNaN(id)
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid supplier ID"

                });

            }


            const allowedFields = [

                "companyName",
                "contactPerson",
                "phone",
                "whatsapp",
                "email",
                "city",
                "address",
                "status",
                "logo"

            ];


            const updateData = {};


            for (
                const field
                of allowedFields
            ) {

                if (
                    req.body[field] !==
                    undefined
                ) {

                    updateData[field] =
                        req.body[field];

                }

            }


            if (
                Object.keys(
                    updateData
                ).length ===
                0
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "No valid fields provided for update"

                });

            }


            if (
                updateData.companyName !==
                undefined &&
                updateData.companyName.trim() ===
                ""
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Company name cannot be empty"

                });

            }


            if (
                updateData.email !==
                undefined
            ) {

                updateData.email =
                    updateData.email
                        .trim()
                        .toLowerCase();

            }


            const updatedSupplier =
                await dbSuppliers.findOneAndUpdate(

                    {
                        id:
                            id
                    },

                    {

                        $set:
                            updateData

                    },

                    {

                        new:
                            true,

                        runValidators:
                            true

                    }

                );


            if (
                !updatedSupplier
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Supplier not found"

                });

            }


            res.status(200).json({

                success:
                    true,

                message:
                    "Supplier updated successfully",

                data:
                    updatedSupplier

            });

        }
        catch (error) {

            console.error(
                "Update supplier error:",
                error
            );


            if (
                error.code ===
                11000
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Email already belongs to another supplier"

                });

            }


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to update supplier",

                error:
                    error.message

            });

        }

    }
);


// ===========================================================
// DELETE SUPPLIER
// ===========================================================

app.delete(
    "/suppliers/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            if (
                Number.isNaN(id)
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid supplier ID"

                });

            }


            const supplier =
                await dbSuppliers.findOne({
                    id
                });


            if (
                !supplier
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Supplier not found"

                });

            }


            const deletedSupplier =
                await dbSuppliers.findOneAndDelete({
                    id
                });


            res.status(200).json({

                success:
                    true,

                message:
                    "Supplier deleted successfully",

                data:
                    deletedSupplier

            });

        }
        catch (error) {

            console.error(
                "Delete supplier error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to delete supplier"

            });

        }

    }
);


// ===========================================================
// GET SINGLE SUPPLIER
// ===========================================================

app.get(
    "/suppliers/:id",
    authController.protect,
    async (req, res) => {

        try {

            console.log(
                req.cookies.token
            );


            const id =
                Number(
                    req.params.id
                );


            if (
                Number.isNaN(id)
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid supplier ID"

                });

            }


            const supplier =
                await dbSuppliers.findOne({

                    id:
                        id

                });


            if (
                !supplier
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Supplier not found"

                });

            }


            res.status(200).json({

                success:
                    true,

                data:
                    supplier

            });

        }
        catch (error) {

            console.error(
                "Get supplier error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch supplier",

                error:
                    error.message

            });

        }

    }
);


// ===========================================================
// GET SUPPLIER INVOICES
// ===========================================================

app.get(
    "/suppliers/:id/invoices",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            if (
                Number.isNaN(id)
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid supplier ID"

                });

            }


            const invoices =
                await dbInvoice
                    .find({

                        type:
                            "supplier",

                        partyId:
                            id

                    })
                    .sort({

                        date:
                            -1

                    });


            res.json({

                success:
                    true,

                invoices

            });

        }
        catch (error) {

            console.error(
                "Supplier invoices error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch supplier invoices"

            });

        }

    }
);


// ===========================================================
// GET SUPPLIER PRODUCTS
// ===========================================================

app.get(
    "/suppliers/:id/products",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            if (
                Number.isNaN(id)
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid supplier ID"

                });

            }


            const supplier =
                await dbSuppliers.findOne({

                    id:
                        id

                });


            if (
                !supplier
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Supplier not found"

                });

            }


            const products =
                await dbProduct.find({

                    company:
                        supplier.companyName

                })
                .sort({

                    id:
                        1

                });


            res.json({

                success:
                    true,

                products

            });

        }
        catch (error) {

            console.error(
                "Supplier products error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch supplier products"

            });

        }

    }
);


// ===========================================================
// DASHBOARD
// ===========================================================

app.get(
    "/dashboard",
    authController.protect,
    async (req, res) => {

        try {

            const now =
                new Date();


            const startOfDay =
                new Date(

                    now.getFullYear(),
                    now.getMonth(),
                    now.getDate()

                );


            const endOfDay =
                new Date(

                    now.getFullYear(),
                    now.getMonth(),
                    now.getDate() + 1

                );


            const products =
                await dbProduct.find()
                    .select(
                        "id name company qunatity salePrice purchasePrice category"
                    )
                    .lean();


            const totalSalesmen =
                await dbSalesman.countDocuments({

                    status:
                        true

                });


            const stockResult =
                await dbProduct.aggregate([

                    {

                        $group: {

                            _id:
                                null,

                            totalStock: {

                                $sum: {

                                    $ifNull: [
                                        "$qunatity",
                                        0
                                    ]

                                }

                            }

                        }

                    }

                ]);


            const totalStocks =
                stockResult[0]?.totalStock ||
                0;


            const stockOverview =
                products.map(
                    product => {

                        const stock =
                            Number(
                                product.qunatity
                            ) || 0;


                        const salePrice =
                            Number(
                                product.salePrice
                            ) || 0;


                        return {

                            id:
                                product.id,

                            productName:
                                product.name,

                            brand:
                                product.company,

                            stock:
                                stock,

                            salePrice:
                                salePrice,

                            totalValue:
                                stock *
                                salePrice

                        };

                    }
                );


            const todayInvoices =
                await dbInvoice.find({

                    type:
                        "salesman",

                    date: {

                        $gte:
                            startOfDay,

                        $lt:
                            endOfDay

                    }

                }).lean();


            const todayIssued =
                todayInvoices.length;


            const todaySalesValue =
                todayInvoices.reduce(

                    (
                        sum,
                        invoice
                    ) => {

                        return sum +
                            (
                                Number(
                                    invoice.netTotal
                                ) || 0
                            );

                    },
                    0

                );


            const recentInvoiceDocs =
                await dbInvoice.find()
                    .sort({
                        date:
                            -1
                    })
                    .limit(5)
                    .lean();


            const recentInvoices =
                recentInvoiceDocs.map(
                    invoice => {

                        return {

                            id:
                                invoice._id,

                            invoiceNo:
                                invoice.id,

                            date:
                                invoice.date,

                            salesman:
                                invoice.partyName,

                            total:
                                Number(
                                    invoice.netTotal
                                ) || 0

                        };

                    }
                );


            const topSalesmen =
                await dbInvoice.aggregate([

                    {

                        $match: {

                            type:
                                "salesman"

                        }

                    },

                    {

                        $group: {

                            _id:
                                "$partyId",

                            name: {

                                $first:
                                    "$partyName"

                            },

                            totalSales: {

                                $sum: {

                                    $ifNull: [
                                        "$netTotal",
                                        0
                                    ]

                                }

                            },

                            totalInvoices: {

                                $sum:
                                    1

                            }

                        }

                    },

                    {

                        $sort: {

                            totalSales:
                                -1

                        }

                    },

                    {

                        $limit:
                            5

                    }

                ]);


            const maxSales =
                topSalesmen.length > 0
                    ? topSalesmen[0].totalSales
                    : 0;


            const formattedTopSalesmen =
                topSalesmen.map(
                    salesman => {

                        return {

                            id:
                                salesman._id,

                            name:
                                salesman.name ||
                                "-",

                            totalSales:
                                salesman.totalSales ||
                                0,

                            totalInvoices:
                                salesman.totalInvoices ||
                                0,

                            percentage:
                                maxSales > 0
                                    ? Math.round(
                                        (
                                            salesman.totalSales /
                                            maxSales
                                        ) *
                                        100
                                    )
                                    : 0

                        };

                    }
                );


            res.json({

                success:
                    true,

                stats: {

                    totalProducts:
                        products.length,

                    totalStocks,

                    totalSalesmen,

                    todayIssued,

                    todaySalesValue

                },

                stockOverview,

                recentInvoices,

                topSalesmen:
                    formattedTopSalesmen

            });

        }
        catch (error) {

            console.error(
                "Dashboard Error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to load dashboard",

                error:
                    error.message

            });

        }

    }
);


app.get(
    '/getMe',
    authController.protect,
    authController.GetMe
);



app.patch(
    '/getMe',
    authController.protect,
    authController.UpdateMe
);


// ==========================================
// CHANGE CURRENT USER PASSWORD
// ==========================================

app.patch(
    "/change-password",
    authController.protect,
    authController.UpdatePassword
);

// ============================================================
// GET COMPANY AND BILL SETTINGS
// ALL AUTHENTICATED USERS
// ============================================================

app.get(
    "/company-settings",
    authController.protect,
    async (req, res) => {

        try {

            // ----------------------------------------
            // GET EXISTING SETTINGS
            // ----------------------------------------

            let settings =
                await CompanySettings.findOne({
                    key: "default"
                });


            // ----------------------------------------
            // CREATE DEFAULT SETTINGS IF MISSING
            // ----------------------------------------

            if (!settings) {

                try {

                    settings =
                        await CompanySettings.create({
                            key: "default"
                        });

                }
                catch (createError) {

                    // Handle simultaneous first requests.
                    if (createError.code === 11000) {

                        settings =
                            await CompanySettings.findOne({
                                key: "default"
                            });

                    } else {

                        throw createError;

                    }

                }

            }


            if (!settings) {

                throw new Error(
                    "Unable to initialize company settings."
                );

            }


            // ----------------------------------------
            // RESPONSE
            // ----------------------------------------

            return res.status(200).json({

                success: true,

                settings:
                    settings.toObject()

            });

        }
        catch (error) {

            console.error(
                "GET Company Settings Error:",
                error
            );

            return res.status(500).json({

                success: false,

                message:
                    "Failed to retrieve company settings."

            });

        }

    }
);


// ============================================================
// UPDATE COMPANY AND BILL SETTINGS
// ADMIN ONLY
// ============================================================

app.put(
    "/company-settings",
    authController.protect,
    async (req, res) => {
        try {
            const body = req.body || {};

            // Only these two settings sections can be updated.
            const allowedSections = ["company", "billTemplates"];

            const unknownSections = Object.keys(body).filter(
                key => !allowedSections.includes(key)
            );

            if (unknownSections.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid settings section supplied."
                });
            }

            if (
                !body.company &&
                !body.billTemplates
            ) {
                return res.status(400).json({
                    success: false,
                    message: "No settings were supplied."
                });
            }

            const settings = await CompanySettings.findOne({
                key: "default"
            });

            if (!settings) {
                return res.status(404).json({
                    success: false,
                    message: "Company settings have not been initialized."
                });
            }

            const currentSettings = settings.toObject();

            // --------------------------------------------------
            // VALIDATE AND MERGE SETTINGS
            // --------------------------------------------------

            function mergeAllowedValues(current, incoming, path) {

                if (Array.isArray(current)) {

                    if (!Array.isArray(incoming)) {
                        throw new Error(`${path} must be an array.`);
                    }

                    if (incoming.length > 100) {
                        throw new Error(`${path} contains too many entries.`);
                    }

                    if (current.length === 0) {

                        if (
                            incoming.length === 0 ||
                            incoming.every(value => typeof value === "string")
                        ) {
                            return [...incoming];
                        }

                        throw new Error(
                            `${path} contains an unsupported array structure.`
                        );
                    }

                    const firstItem = current[0];

                    // Arrays of strings
                    if (typeof firstItem === "string") {

                        if (
                            !incoming.every(
                                value =>
                                    typeof value === "string" &&
                                    value.length <= 5000
                            )
                        ) {
                            throw new Error(
                                `${path} must contain valid text values.`
                            );
                        }

                        return [...incoming];
                    }

                    // Arrays of configurable objects
                    if (
                        firstItem &&
                        typeof firstItem === "object" &&
                        !Array.isArray(firstItem)
                    ) {

                        return incoming.map((item, index) => {

                            if (
                                !item ||
                                typeof item !== "object" ||
                                Array.isArray(item)
                            ) {
                                throw new Error(
                                    `${path}[${index}] must be an object.`
                                );
                            }

                            let reference = current[index] || firstItem;

                            // Match existing entries by key when available.
                            if (item.key !== undefined) {
                                const matchingItem = current.find(
                                    existing =>
                                        existing &&
                                        existing.key === item.key
                                );

                                if (matchingItem) {
                                    reference = matchingItem;
                                }
                            }

                            return mergeAllowedValues(
                                reference,
                                item,
                                `${path}[${index}]`
                            );
                        });
                    }

                    throw new Error(
                        `${path} has an unsupported array structure.`
                    );
                }

                // Nested objects
                if (
                    current &&
                    typeof current === "object"
                ) {

                    if (
                        !incoming ||
                        typeof incoming !== "object" ||
                        Array.isArray(incoming)
                    ) {
                        throw new Error(`${path} must be an object.`);
                    }

                    const result = { ...current };

                    for (const [key, value] of Object.entries(incoming)) {

                        if (
                            !Object.prototype.hasOwnProperty.call(
                                current,
                                key
                            )
                        ) {
                            throw new Error(
                                `Unknown settings field: ${path}.${key}`
                            );
                        }

                        result[key] = mergeAllowedValues(
                            current[key],
                            value,
                            `${path}.${key}`
                        );
                    }

                    return result;
                }

                // Text values
                if (typeof current === "string") {

                    if (
                        typeof incoming !== "string" ||
                        incoming.length > 5000
                    ) {
                        throw new Error(
                            `${path} must be valid text.`
                        );
                    }

                    return incoming;
                }

                // Boolean values
                if (typeof current === "boolean") {

                    if (typeof incoming !== "boolean") {
                        throw new Error(
                            `${path} must be true or false.`
                        );
                    }

                    return incoming;
                }

                // Numeric values
                if (typeof current === "number") {

                    if (
                        typeof incoming !== "number" ||
                        !Number.isFinite(incoming)
                    ) {
                        throw new Error(
                            `${path} must be a valid number.`
                        );
                    }

                    return incoming;
                }

                // Null values
                if (current === null && incoming === null) {
                    return null;
                }

                throw new Error(
                    `${path} contains an unsupported value.`
                );
            }

            // --------------------------------------------------
            // PREPARE UPDATED SETTINGS
            // --------------------------------------------------

            let updatedCompany = currentSettings.company;
            let updatedTemplates = currentSettings.billTemplates;

            try {

                if (body.company !== undefined) {
                    updatedCompany = mergeAllowedValues(
                        currentSettings.company,
                        body.company,
                        "company"
                    );
                }

                if (body.billTemplates !== undefined) {
                    updatedTemplates = mergeAllowedValues(
                        currentSettings.billTemplates,
                        body.billTemplates,
                        "billTemplates"
                    );
                }

            } catch (validationError) {

                return res.status(400).json({
                    success: false,
                    message: validationError.message
                });
            }

            // --------------------------------------------------
            // SAVE TO MONGODB
            // --------------------------------------------------

            settings.company = updatedCompany;

            settings.billTemplates = updatedTemplates;

            // billTemplates uses Mixed, so explicitly mark it modified.
            settings.markModified("billTemplates");

            await settings.save();

            return res.status(200).json({
                success: true,
                message: "Company and bill settings saved successfully.",
                settings: settings.toObject()
            });

        } catch (error) {

            console.error(
                "UPDATE Company Settings Error:",
                error
            );

            return res.status(500).json({
                success: false,
                message: "Failed to save company settings."
            });
        }
    }
);

// ============================================================
// GET ALL EXPENSES
// ============================================================

app.get(
    "/expenses",
    authController.protect,
    async (req, res) => {

        try {

            const expenseDocs =
                await ExpenseInvoice
                    .find()
                    .sort({

                        date:
                            -1,

                        _id:
                            -1

                    })
                    .lean();


            const expenses =
                expenseDocs.map(
                    formatExpenseWithBalance
                );


            res.status(200).json({

                success:
                    true,

                expenses

            });

        }
        catch (error) {

            console.error(
                "GET /expenses error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch expenses."

            });

        }

    }
);


// ============================================================
// CREATE EXPENSE
// ============================================================

app.post(
    "/expenses",
    authController.protect,
    async (req, res) => {

        try {

            const body =
                req.body || {};


            let profileId =
                null;


            // ------------------------------------------------
            // PROFILE VALIDATION
            // ------------------------------------------------

            if (
                body.profileId !== undefined &&
                body.profileId !== null &&
                String(
                    body.profileId
                ).trim() !== ""
            ) {

                profileId =
                    String(
                        body.profileId
                    ).trim();


                let profile;


                try {

                    profile =
                        await ExpenseProfile.findById(
                            profileId
                        );

                }
                catch (error) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Invalid expense profile."

                    });

                }


                if (
                    !profile
                ) {

                    return res.status(404).json({

                        success:
                            false,

                        message:
                            "Expense profile not found."

                    });

                }


                if (
                    body.expenseType ===
                    "salary" &&
                    profile.profileType !==
                    "worker"
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Salary expenses must use a worker profile."

                    });

                }


                if (
                    body.expenseType ===
                    "general" &&
                    profile.profileType !==
                    "vendor"
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "General expenses must use a vendor profile."

                    });

                }

            }


            // ------------------------------------------------
            // BASIC VALIDATION
            // ------------------------------------------------

            if (
                !body.id
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense ID is required."

                });

            }


            if (
                !body.invoiceNo
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invoice number is required."

                });

            }


            const amount =
                Number(
                    body.amount || 0
                );


            if (
                !Number.isFinite(amount) ||
                amount <= 0
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense amount must be greater than zero."

                });

            }


            if (
                !body.date
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense date is required."

                });

            }


            const expenseDate =
                new Date(
                    body.date
                );


            if (
                Number.isNaN(
                    expenseDate.getTime()
                )
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid expense date."

                });

            }


            // ------------------------------------------------
            // PAYMENT HISTORY VALIDATION
            // ------------------------------------------------

            let normalizedPaymentHistory =
                null;


            try {

                normalizedPaymentHistory =
    normalizePaymentHistory(
        body.paymentHistory
    );

            }
            catch (error) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        error.message

                });

            }


            // ------------------------------------------------
            // REMOVE MONGODB-MANAGED FIELDS
            // ------------------------------------------------

            const {

                _id,
                __v,
                createdAt,
                updatedAt,
                paymentHistory: ignoredPaymentHistory,
                ...expenseData

            } =
                body;


            const updateData = {

                ...expenseData,

                id:
                    String(
                        body.id
                    ),

                invoiceNo:
                    String(
                        body.invoiceNo
                    ),

                type:
                    "expense",

                profileId,

                amount,

                date:
                    expenseDate

            };


            // Only update paymentHistory when the client
            // actually supplied it.
            //
            // This preserves an existing invoice's payments
            // during ordinary updates/retries that do not
            // send the paymentHistory field.
            if (
                normalizedPaymentHistory !==
                null
            ) {

                updateData.paymentHistory =
                    normalizedPaymentHistory;

            }


            // ------------------------------------------------
            // SAVE EXPENSE INVOICE
            // ------------------------------------------------

            const expense =
                await ExpenseInvoice
                    .findOneAndUpdate(

                        {

                            id:
                                String(
                                    body.id
                                )

                        },

                        {

                            $set:
                                updateData

                        },

                        {

                            new:
                                true,

                            upsert:
                                true,

                            setDefaultsOnInsert:
                                true,

                            runValidators:
                                true

                        }

                    );


            const formattedExpense =
                formatExpenseWithBalance(
                    expense
                );


            res.status(200).json({

                success:
                    true,

                message:
                    "Expense invoice saved successfully.",

                expense:
                    formattedExpense

            });

        }
        catch (error) {

            console.error(
                "POST /expenses error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to save expense invoice."

            });

        }

    }
);


// ============================================================
// UPDATE EXPENSE
// ============================================================

app.put(
    "/expenses/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                String(
                    req.params.id || ""
                );


            const body =
                req.body || {};


            // ------------------------------------------------
            // BASIC ID VALIDATION
            // ------------------------------------------------

            if (
                !id
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense ID is required."

                });

            }


            // ------------------------------------------------
            // FIND EXISTING EXPENSE
            // ------------------------------------------------

            const existingExpense =
                await ExpenseInvoice.findOne({
                    id
                });


            if (
                !existingExpense
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Expense invoice not found."

                });

            }


            // ------------------------------------------------
            // PROFILE ID
            // ------------------------------------------------

            let profileId =
                existingExpense.profileId ||
                null;


            if (
                body.profileId !==
                undefined
            ) {

                if (
                    body.profileId ===
                    null ||
                    String(
                        body.profileId
                    ).trim() === ""
                ) {

                    profileId =
                        null;

                }
                else {

                    profileId =
                        String(
                            body.profileId
                        ).trim();


                    let profile;


                    try {

                        profile =
                            await ExpenseProfile.findById(
                                profileId
                            );

                    }
                    catch (error) {

                        return res.status(400).json({

                            success:
                                false,

                            message:
                                "Invalid expense profile."

                        });

                    }


                    if (
                        !profile
                    ) {

                        return res.status(404).json({

                            success:
                                false,

                            message:
                                "Expense profile not found."

                        });

                    }


                    if (
                        body.expenseType ===
                        "salary" &&
                        profile.profileType !==
                        "worker"
                    ) {

                        return res.status(400).json({

                            success:
                                false,

                            message:
                                "Salary expenses must use a worker profile."

                        });

                    }


                    if (
                        body.expenseType ===
                        "general" &&
                        profile.profileType !==
                        "vendor"
                    ) {

                        return res.status(400).json({

                            success:
                                false,

                            message:
                                "General expenses must use a vendor profile."

                        });

                    }

                }

            }
            else {

                if (
                    existingExpense.profileId &&
                    body.expenseType !==
                    undefined
                ) {

                    const existingProfile =
                        await ExpenseProfile.findById(
                            existingExpense.profileId
                        );


                    if (
                        existingProfile &&
                        body.expenseType ===
                        "salary" &&
                        existingProfile.profileType !==
                        "worker"
                    ) {

                        return res.status(400).json({

                            success:
                                false,

                            message:
                                "Salary expenses must use a worker profile."

                        });

                    }


                    if (
                        existingProfile &&
                        body.expenseType ===
                        "general" &&
                        existingProfile.profileType !==
                        "vendor"
                    ) {

                        return res.status(400).json({

                            success:
                                false,

                            message:
                                "General expenses must use a vendor profile."

                        });

                    }

                }

            }


            // ------------------------------------------------
            // AMOUNT VALIDATION
            // ------------------------------------------------

            const amount =
                Number(
                    body.amount || 0
                );


            if (
                !Number.isFinite(amount) ||
                amount <= 0
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense amount must be greater than zero."

                });

            }


            // ------------------------------------------------
            // DATE VALIDATION
            // ------------------------------------------------

            if (
                !body.date
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense date is required."

                });

            }


            const expenseDate =
                new Date(
                    body.date
                );


            if (
                Number.isNaN(
                    expenseDate.getTime()
                )
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid expense date."

                });

            }


            // ------------------------------------------------
            // PAYMENT HISTORY
            // ------------------------------------------------
            //
            // If paymentHistory is supplied, validate it.
            //
            // If it is not supplied, preserve the existing
            // payment history.
            // ------------------------------------------------

            let normalizedPaymentHistory =
                null;


            if (
                body.paymentHistory !==
                undefined
            ) {

                try {

                  normalizedPaymentHistory =
    normalizePaymentHistory(
        body.paymentHistory
    );

                }
                catch (error) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            error.message

                    });

                }

            }


            // ------------------------------------------------
            // REMOVE MONGODB-MANAGED FIELDS
            // ------------------------------------------------

            const {

                _id,
                __v,
                createdAt,
                updatedAt,
                paymentHistory: ignoredPaymentHistory,
                ...expenseData

            } =
                body;


            const updateData = {

                ...expenseData,

                id,

                type:
                    "expense",

                profileId,

                amount,

                date:
                    expenseDate

            };


            if (
                normalizedPaymentHistory !==
                null
            ) {

                updateData.paymentHistory =
                    normalizedPaymentHistory;

            }


            // ------------------------------------------------
            // UPDATE EXPENSE INVOICE
            // ------------------------------------------------

            const expense =
                await ExpenseInvoice
                    .findOneAndUpdate(

                        {
                            id
                        },

                        {

                            $set:
                                updateData

                        },

                        {

                            new:
                                true,

                            runValidators:
                                true

                        }

                    );


            if (
                !expense
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Expense invoice not found."

                });

            }


            const formattedExpense =
                formatExpenseWithBalance(
                    expense
                );


            res.status(200).json({

                success:
                    true,

                message:
                    "Expense invoice updated successfully.",

                expense:
                    formattedExpense

            });

        }
        catch (error) {

            console.error(
                "PUT /expenses/:id error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to update expense invoice."

            });

        }

    }
);


// ============================================================
// DELETE EXPENSE
// ============================================================

app.delete(
    "/expenses/:id",
    authController.protect,
    async (req, res) => {

        try {

            const id =
                String(
                    req.params.id || ""
                );


            if (
                !id
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense ID is required."

                });

            }


            const deleted =
                await ExpenseInvoice.findOneAndDelete({

                    id

                });


            if (
                !deleted
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Expense invoice not found."

                });

            }


            res.status(200).json({

                success:
                    true,

                message:
                    "Expense invoice deleted successfully."

            });

        }
        catch (error) {

            console.error(
                "DELETE /expenses/:id error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to delete expense invoice."

            });

        }

    }
);


// ============================================================
// EXPENSE PROFILES
// Vendors / Payees / Workers
// ============================================================


// ============================================================
// GET ALL EXPENSE PROFILES
// ============================================================

app.get(
    "/expense-profiles",
    authController.protect,
    async (req, res) => {

        try {

            const profiles =
                await ExpenseProfile
                    .find()
                    .sort({

                        profileType:
                            1,

                        name:
                            1

                    })
                    .lean();


            res.status(200).json({

                success:
                    true,

                profiles

            });

        }
        catch (error) {

            console.error(
                "GET /expense-profiles error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch expense profiles."

            });

        }

    }
);


// ============================================================
// GET ONE EXPENSE PROFILE
// WITH EXPENSE HISTORY + PAYMENT HISTORY + BALANCES
// ============================================================

app.get(
    "/expense-profiles/:id",
    authController.protect,
    async (req, res) => {

        try {

            const result =
                await calculateExpenseProfileSummary(
                    req.params.id
                );


            if (
                !result
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Expense profile not found."

                });

            }


            res.status(200).json({

                success:
                    true,

                profile:
                    result.profile,

                summary:
                    result.summary,

                expenses:
                    result.expenses,

                payments:
                    result.payments

            });

        }
        catch (error) {

            console.error(
                "GET /expense-profiles/:id error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch expense profile."

            });

        }

    }
);


// ============================================================
// CREATE EXPENSE PROFILE
// ============================================================

app.post(
    "/expense-profiles",
    authController.protect,
    async (req, res) => {

        try {

            const body =
                req.body || {};


            const profileType =
                String(
                    body.profileType || ""
                ).trim();


            const name =
                String(
                    body.name || ""
                ).trim();


            if (
                ![
                    "vendor",
                    "worker"
                ].includes(profileType)
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Profile type must be vendor or worker."

                });

            }


            if (
                !name
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Profile name is required."

                });

            }


            const salaryAmount =
                Number(
                    body.salaryAmount || 0
                );


            const openingBalance =
                Number(
                    body.openingBalance || 0
                );


            if (
                !Number.isFinite(
                    salaryAmount
                ) ||
                salaryAmount < 0
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid salary amount."

                });

            }


            if (
                !Number.isFinite(
                    openingBalance
                ) ||
                openingBalance < 0
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid opening balance."

                });

            }


            const profile =
                await ExpenseProfile.create({

                    profileType,

                    name,

                    phone:
                        String(
                            body.phone || ""
                        ).trim(),

                    email:
                        String(
                            body.email || ""
                        )
                            .trim()
                            .toLowerCase(),

                    address:
                        String(
                            body.address || ""
                        ).trim(),

                    role:
                        profileType ===
                        "worker"
                            ? String(
                                body.role || ""
                            ).trim()
                            : "",

                    salaryType:
                        profileType ===
                        "worker"
                            ? (
                                body.salaryType ===
                                "Daily"
                                    ? "Daily"
                                    : (
                                        body.salaryType ===
                                        "Monthly"
                                            ? "Monthly"
                                            : ""
                                    )
                            )
                            : "",

                    salaryAmount:
                        profileType ===
                        "worker"
                            ? salaryAmount
                            : 0,

                    openingBalance,

                    status:
                        body.status ===
                        "inactive"
                            ? "inactive"
                            : "active",

                    notes:
                        String(
                            body.notes || ""
                        ).trim()

                });


            res.status(201).json({

                success:
                    true,

                message:
                    "Expense profile created successfully.",

                profile:
                    profile.toObject()

            });

        }
        catch (error) {

            console.error(
                "POST /expense-profiles error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to create expense profile."

            });

        }

    }
);


// ============================================================
// UPDATE EXPENSE PROFILE
// ============================================================

app.put(
    "/expense-profiles/:id",
    authController.protect,
    async (req, res) => {

        try {

            const profile =
                await ExpenseProfile.findById(
                    req.params.id
                );


            if (
                !profile
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Expense profile not found."

                });

            }


            const body =
                req.body || {};


            if (
                body.profileType !==
                undefined
            ) {

                if (
                    ![
                        "vendor",
                        "worker"
                    ].includes(
                        body.profileType
                    )
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Invalid profile type."

                    });

                }


                profile.profileType =
                    body.profileType;

            }


            if (
                body.name !==
                undefined
            ) {

                const name =
                    String(
                        body.name || ""
                    ).trim();


                if (
                    !name
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Profile name is required."

                    });

                }


                profile.name =
                    name;

            }


            if (
                body.phone !==
                undefined
            ) {

                profile.phone =
                    String(
                        body.phone || ""
                    ).trim();

            }


            if (
                body.email !==
                undefined
            ) {

                profile.email =
                    String(
                        body.email || ""
                    )
                        .trim()
                        .toLowerCase();

            }


            if (
                body.address !==
                undefined
            ) {

                profile.address =
                    String(
                        body.address || ""
                    ).trim();

            }


            if (
                body.role !==
                undefined
            ) {

                profile.role =
                    String(
                        body.role || ""
                    ).trim();

            }


            if (
                body.salaryType !==
                undefined
            ) {

                if (
                    ![
                        "",
                        "Monthly",
                        "Daily"
                    ].includes(
                        body.salaryType
                    )
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Invalid salary type."

                    });

                }


                profile.salaryType =
                    body.salaryType;

            }


            if (
                body.salaryAmount !==
                undefined
            ) {

                const salaryAmount =
                    Number(
                        body.salaryAmount || 0
                    );


                if (
                    !Number.isFinite(
                        salaryAmount
                    ) ||
                    salaryAmount < 0
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Invalid salary amount."

                    });

                }


                profile.salaryAmount =
                    salaryAmount;

            }


            if (
                body.openingBalance !==
                undefined
            ) {

                const openingBalance =
                    Number(
                        body.openingBalance || 0
                    );


                if (
                    !Number.isFinite(
                        openingBalance
                    ) ||
                    openingBalance < 0
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Invalid opening balance."

                    });

                }


                profile.openingBalance =
                    openingBalance;

            }


            if (
                body.status !==
                undefined
            ) {

                profile.status =
                    body.status ===
                    "inactive"
                        ? "inactive"
                        : "active";

            }


            if (
                body.notes !==
                undefined
            ) {

                profile.notes =
                    String(
                        body.notes || ""
                    ).trim();

            }


            if (
                profile.profileType ===
                "vendor"
            ) {

                profile.role =
                    "";

                profile.salaryType =
                    "";

                profile.salaryAmount =
                    0;

            }


            await profile.save();


            res.status(200).json({

                success:
                    true,

                message:
                    "Expense profile updated successfully.",

                profile:
                    profile.toObject()

            });

        }
        catch (error) {

            console.error(
                "PUT /expense-profiles/:id error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to update expense profile."

            });

        }

    }
);


// ============================================================
// DELETE EXPENSE PROFILE
// ============================================================

app.delete(
    "/expense-profiles/:id",
    authController.protect,
    async (req, res) => {

        try {

            const profile =
                await ExpenseProfile.findById(
                    req.params.id
                );


            if (
                !profile
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Expense profile not found."

                });

            }


            const linkedExpense =
                await ExpenseInvoice.findOne({

                    profileId:
                        profile._id

                });


            if (
                linkedExpense
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "This expense profile cannot be deleted because it has linked expense invoices."

                });

            }


            await ExpenseProfile.findByIdAndDelete(
                req.params.id
            );


            res.status(200).json({

                success:
                    true,

                message:
                    "Expense profile deleted successfully."

            });

        }
        catch (error) {

            console.error(
                "DELETE /expense-profiles/:id error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to delete expense profile."

            });

        }

    }
);


// ============================================================
// EXPENSE PAYMENTS
//
// COMPATIBILITY ROUTES ONLY
//
// These routes now work with:
//
// ExpenseInvoice.paymentHistory
//
// They DO NOT use PaymentTransaction.
// ============================================================


// ============================================================
// GET PAYMENTS
//
// Optional:
// /expense-payments
// /expense-payments?profileId=...
// ============================================================

app.get(
    "/expense-payments",
    authController.protect,
    async (req, res) => {

        try {

            const profileId =
                String(
                    req.query.profileId || ""
                ).trim();


            const filter = {};


            if (
                profileId
            ) {

                try {

                    filter.profileId =
                        profileId;


                    const profile =
                        await ExpenseProfile.findById(
                            profileId
                        );


                    if (
                        !profile
                    ) {

                        return res.status(404).json({

                            success:
                                false,

                            message:
                                "Expense profile not found."

                        });

                    }

                }
                catch (error) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Invalid expense profile."

                    });

                }

            }


            const expenses =
                await ExpenseInvoice
                    .find(filter)
                    .sort({

                        date:
                            -1,

                        _id:
                            -1

                    })
                    .lean();


            const payments = [];


            for (
                const expense
                of expenses
            ) {

                const history =
                    Array.isArray(
                        expense.paymentHistory
                    )
                        ? expense.paymentHistory
                        : [];


                for (
                    const payment
                    of history
                ) {

                    payments.push({

                        id:
                            payment.id,

                        profileId:
                            expense.profileId,

                        expenseId:
                            expense.id,

                        invoiceNo:
                            expense.invoiceNo,

                        amount:
                            Number(
                                payment.amount
                            ) || 0,

                        date:
                            payment.date,

                        notes:
                            payment.notes || ""

                    });

                }

            }


            payments.sort(
                (
                    a,
                    b
                ) => {

                    return (
                        new Date(b.date).getTime()
                    ) -
                    (
                        new Date(a.date).getTime()
                    );

                }
            );


            res.status(200).json({

                success:
                    true,

                payments

            });

        }
        catch (error) {

            console.error(
                "GET /expense-payments error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to fetch expense payments."

            });

        }

    }
);


// ============================================================
// CREATE PAYMENT
//
// A payment MUST be attached to an existing expense invoice.
// ============================================================

app.post(
    "/expense-payments",
    authController.protect,
    async (req, res) => {

        try {

            const body =
                req.body || {};


            const paymentId =
                String(
                    body.id || ""
                ).trim();


            const expenseId =
                String(
                    body.expenseId ||
                    body.invoiceId ||
                    body.expenseInvoiceId ||
                    ""
                ).trim();


            // ------------------------------------------------
            // PAYMENT ID
            // ------------------------------------------------

            if (
                !paymentId
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Payment ID is required."

                });

            }


            // ------------------------------------------------
            // INVOICE ID
            // ------------------------------------------------

            if (
                !expenseId
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Expense invoice ID is required."

                });

            }


            // ------------------------------------------------
            // IDEMPOTENCY
            //
            // Same payment ID anywhere in the embedded
            // payment history means the payment already exists.
            // ------------------------------------------------

            const existingPaymentInvoice =
                await ExpenseInvoice.findOne({

                    "paymentHistory.id":
                        paymentId

                });


            if (
                existingPaymentInvoice
            ) {

                const existingPayment =
                    (
                        existingPaymentInvoice.paymentHistory ||
                        []
                    ).find(
                        payment =>
                            payment.id ===
                            paymentId
                    );


                return res.status(200).json({

                    success:
                        true,

                    message:
                        "Payment already exists.",

                    payment: {

                        id:
                            existingPayment.id,

                        profileId:
                            existingPaymentInvoice.profileId,

                        expenseId:
                            existingPaymentInvoice.id,

                        invoiceNo:
                            existingPaymentInvoice.invoiceNo,

                        amount:
                            existingPayment.amount,

                        date:
                            existingPayment.date,

                        notes:
                            existingPayment.notes || ""

                    },

                    expense:
                        formatExpenseWithBalance(
                            existingPaymentInvoice
                        )

                });

            }


            // ------------------------------------------------
            // FIND EXPENSE INVOICE
            // ------------------------------------------------

            const expense =
                await ExpenseInvoice.findOne({

                    id:
                        expenseId

                });


            if (
                !expense
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Expense invoice not found."

                });

            }


            if (
                !expense.profileId
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "This expense invoice is not linked to an expense profile."

                });

            }


            // ------------------------------------------------
            // OPTIONAL PROFILE VALIDATION
            // ------------------------------------------------

            if (
                body.profileId !==
                undefined
            ) {

                const requestedProfileId =
                    String(
                        body.profileId || ""
                    ).trim();


                if (
                    requestedProfileId !==
                    String(
                        expense.profileId
                    )
                ) {

                    return res.status(400).json({

                        success:
                            false,

                        message:
                            "Payment profile does not match the expense invoice profile."

                    });

                }

            }


            // ------------------------------------------------
            // AMOUNT
            // ------------------------------------------------

            const amount =
                Number(
                    body.amount || 0
                );


            if (
                !Number.isFinite(amount) ||
                amount <= 0
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Payment amount must be greater than zero."

                });

            }


            // ------------------------------------------------
            // DATE
            // ------------------------------------------------

            if (
                !body.date
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Payment date is required."

                });

            }


            const paymentDate =
                new Date(
                    body.date
                );


            if (
                Number.isNaN(
                    paymentDate.getTime()
                )
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid payment date."

                });

            }


            // ------------------------------------------------
            // CURRENT INVOICE BALANCE
            // ---------------------------------

            //Excluded

            // ------------------------------------------------
            // ADD EMBEDDED PAYMENT
            // ------------------------------------------------

            expense.paymentHistory.push({

                id:
                    paymentId,

                amount,

                date:
                    paymentDate,

                notes:
                    String(
                        body.notes || ""
                    ).trim()

            });


            await expense.save();


            const updatedExpense =
                formatExpenseWithBalance(
                    expense
                );


            res.status(201).json({

                success:
                    true,

                message:
                    "Payment recorded successfully.",

                payment: {

                    id:
                        paymentId,

                    profileId:
                        expense.profileId,

                    expenseId:
                        expense.id,

                    invoiceNo:
                        expense.invoiceNo,

                    amount,

                    date:
                        paymentDate,

                    notes:
                        String(
                            body.notes || ""
                        ).trim()

                },

                expense:
                    updatedExpense,

                outstandingAfterPayment:
                    updatedExpense.outstanding

            });

        }
        catch (error) {

            console.error(
                "POST /expense-payments error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to record payment."

            });

        }

    }
);


// ============================================================
// UPDATE PAYMENT
//
// Updates the payment inside the existing invoice.
// ============================================================

app.put(
    "/expense-payments/:id",
    authController.protect,
    async (req, res) => {

        try {

            const paymentId =
                String(
                    req.params.id || ""
                ).trim();


            if (
                !paymentId
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Payment ID is required."

                });

            }


            const expense =
                await ExpenseInvoice.findOne({

                    "paymentHistory.id":
                        paymentId

                });


            if (
                !expense
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Payment not found."

                });

            }


            const paymentIndex =
                (
                    expense.paymentHistory ||
                    []
                ).findIndex(
                    payment =>
                        payment.id ===
                        paymentId
                );


            if (
                paymentIndex ===
                -1
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Payment not found."

                });

            }


            const body =
                req.body || {};


            const existingPayment =
                expense.paymentHistory[
                    paymentIndex
                ];


            // ------------------------------------------------
            // AMOUNT
            // ------------------------------------------------

            const amount =
                Number(
                    body.amount !==
                    undefined
                        ? body.amount
                        : existingPayment.amount
                );


            if (
                !Number.isFinite(amount) ||
                amount <= 0
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Payment amount must be greater than zero."

                });

            }


            // ------------------------------------------------
            // DATE
            // ------------------------------------------------

            const paymentDate =
                body.date !==
                undefined
                    ? new Date(
                        body.date
                    )
                    : new Date(
                        existingPayment.date
                    );


            if (
                Number.isNaN(
                    paymentDate.getTime()
                )
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Invalid payment date."

                });

            }


           

            // ------------------------------------------------
            // UPDATE EMBEDDED PAYMENT
            // ------------------------------------------------

            existingPayment.amount =
                amount;


            existingPayment.date =
                paymentDate;


            if (
                body.notes !==
                undefined
            ) {

                existingPayment.notes =
                    String(
                        body.notes || ""
                    ).trim();

            }


            await expense.save();


            const updatedExpense =
                formatExpenseWithBalance(
                    expense
                );


            res.status(200).json({

                success:
                    true,

                message:
                    "Payment updated successfully.",

                payment: {

                    id:
                        existingPayment.id,

                    profileId:
                        expense.profileId,

                    expenseId:
                        expense.id,

                    invoiceNo:
                        expense.invoiceNo,

                    amount:
                        existingPayment.amount,

                    date:
                        existingPayment.date,

                    notes:
                        existingPayment.notes || ""

                },

                expense:
                    updatedExpense,

                outstandingAfterPayment:
                    updatedExpense.outstanding

            });

        }
        catch (error) {

            console.error(
                "PUT /expense-payments/:id error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to update payment."

            });

        }

    }
);


// ============================================================
// DELETE PAYMENT
//
// Removes the payment from the existing expense invoice.
// ============================================================

app.delete(
    "/expense-payments/:id",
    authController.protect,
    async (req, res) => {

        try {

            const paymentId =
                String(
                    req.params.id || ""
                ).trim();


            if (
                !paymentId
            ) {

                return res.status(400).json({

                    success:
                        false,

                    message:
                        "Payment ID is required."

                });

            }


            const expense =
                await ExpenseInvoice.findOne({

                    "paymentHistory.id":
                        paymentId

                });


            if (
                !expense
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Payment not found."

                });

            }


            const paymentIndex =
                (
                    expense.paymentHistory ||
                    []
                ).findIndex(
                    payment =>
                        payment.id ===
                        paymentId
                );


            if (
                paymentIndex ===
                -1
            ) {

                return res.status(404).json({

                    success:
                        false,

                    message:
                        "Payment not found."

                });

            }


            const deletedPayment =
                expense.paymentHistory[
                    paymentIndex
                ];


            expense.paymentHistory.splice(
                paymentIndex,
                1
            );


            await expense.save();


            const updatedExpense =
                formatExpenseWithBalance(
                    expense
                );


            res.status(200).json({

                success:
                    true,

                message:
                    "Payment deleted successfully.",

                payment: {

                    id:
                        deletedPayment.id,

                    profileId:
                        expense.profileId,

                    expenseId:
                        expense.id,

                    invoiceNo:
                        expense.invoiceNo,

                    amount:
                        deletedPayment.amount,

                    date:
                        deletedPayment.date,

                    notes:
                        deletedPayment.notes || ""

                },

                expense:
                    updatedExpense,

                outstandingAfterPayment:
                    updatedExpense.outstanding

            });

        }
        catch (error) {

            console.error(
                "DELETE /expense-payments/:id error:",
                error
            );


            res.status(500).json({

                success:
                    false,

                message:
                    "Failed to delete payment."

            });

        }

    }
);


// app.get('*',(req,res)=>{
//     res.json({
//         path:"path not found"
//     })
// })


if (require.main === module) {

    app.listen(
        port,
        () => {

            console.log(
                `Server running on port ${port}`
            );

        }
    );

}


module.exports =
    app;