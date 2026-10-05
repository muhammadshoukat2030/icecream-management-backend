const mongoose = require("mongoose");


// ============================================================
// PAYMENT HISTORY SUB-SCHEMA
// Payments belong directly to the expense invoice.
//
// Example:
//
// Expense Total: 15,000
//
// Payment 1: 5,000
// Payment 2: 5,000
//
// Paid Total: 10,000
// Outstanding: 5,000
// ============================================================

const paymentHistorySchema =
    new mongoose.Schema(
        {
            id: {
                type: String,
                required: true,
                trim: true
            },

            amount: {
                type: Number,
                required: true,
                min: 0
            },

            date: {
                type: Date,
                required: true
            },

            notes: {
                type: String,
                default: "",
                trim: true
            }
        },
        {
            _id: false
        }
    );


// ============================================================
// EXPENSE INVOICE
// ============================================================

const expenseInvoiceSchema =
    new mongoose.Schema(
        {
            // ------------------------------------------------
            // EXISTING LOCAL / OFFLINE ID
            // ------------------------------------------------

            id: {
                type: String,
                required: true,
                unique: true,
                index: true
            },


            // ------------------------------------------------
            // EXISTING INVOICE NUMBER
            // ------------------------------------------------

            invoiceNo: {
                type: String,
                required: true,
                unique: true,
                index: true
            },


            // ------------------------------------------------
            // EXPENSE PROFILE
            // Vendor / Payee / Worker
            // ------------------------------------------------

            profileId: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "ExpenseProfile",
                default: null,
                index: true
            },


            // ------------------------------------------------
            // EXISTING TYPE
            // ------------------------------------------------

            type: {
                type: String,
                default: "expense"
            },


            // ------------------------------------------------
            // GENERAL / SALARY
            // ------------------------------------------------

            expenseType: {
                type: String,
                enum: [
                    "general",
                    "salary"
                ],
                required: true
            },


            // ------------------------------------------------
            // CATEGORY
            // ------------------------------------------------

            category: {
                type: String,
                required: true,
                trim: true
            },


            // ------------------------------------------------
            // GENERAL EXPENSE
            // ------------------------------------------------

            expenseName: {
                type: String,
                default: "",
                trim: true
            },


            // ------------------------------------------------
            // WORKER
            // ------------------------------------------------

            workerName: {
                type: String,
                default: "",
                trim: true
            },


            // ------------------------------------------------
            // SALARY
            // ------------------------------------------------

            salaryType: {
                type: String,
                default: ""
            },

            salaryPeriod: {
                type: String,
                default: ""
            },

            baseSalary: {
                type: Number,
                default: 0,
                min: 0
            },

            extraPayment: {
                type: Number,
                default: 0,
                min: 0
            },

            deductions: {
                type: Number,
                default: 0,
                min: 0
            },


            // ------------------------------------------------
            // QUANTITY / UNIT
            // ------------------------------------------------

            quantity: {
                type: Number,
                default: 0,
                min: 0
            },

            unit: {
                type: String,
                default: ""
            },

            unitPrice: {
                type: Number,
                default: 0,
                min: 0
            },


            // ------------------------------------------------
            // TOTAL EXPENSE
            // ------------------------------------------------

            amount: {
                type: Number,
                required: true,
                min: 0
            },


            // ------------------------------------------------
            // EXISTING INVOICE PAYMENT METHOD
            //
            // This is retained for compatibility with your
            // existing ExpenseInvoice system.
            //
            // It is NOT the new payment ledger.
            // ------------------------------------------------

            paymentMethod: {
                type: String,
                default: "Cash"
            },


            // ------------------------------------------------
            // PAYMENT HISTORY
            //
            // All payments made against THIS invoice live here.
            //
            // Initial payment:
            //   paymentHistory = [{ amount: 10000, ... }]
            //
            // Later payment:
            //   another payment is appended.
            // ------------------------------------------------

            paymentHistory: {
                type: [
                    paymentHistorySchema
                ],
                default: []
            },


            // ------------------------------------------------
            // EXPENSE DATE
            // ------------------------------------------------

            date: {
                type: Date,
                required: true,
                index: true
            },


            // ------------------------------------------------
            // NOTES
            // ------------------------------------------------

            notes: {
                type: String,
                default: ""
            }
        },
        {
            timestamps: true,
            collection: "expenseInvoices"
        }
    );


// ============================================================
// INDEXES
// ============================================================

expenseInvoiceSchema.index({
    profileId: 1,
    date: -1
});


// ============================================================
// MODEL
// ============================================================

const ExpenseInvoice =
    mongoose.models.ExpenseInvoice ||
    mongoose.model(
        "ExpenseInvoice",
        expenseInvoiceSchema
    );


module.exports =
    ExpenseInvoice;