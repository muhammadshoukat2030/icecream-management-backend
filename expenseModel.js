const mongoose = require("mongoose");

const expenseInvoiceSchema = new mongoose.Schema(
    {
        id: {
            type: String,
            required: true,
            unique: true,
            index: true
        },

        invoiceNo: {
            type: String,
            required: true,
            unique: true,
            index: true
        },
        profileId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "ExpenseProfile",
    default: null,
    index: true
},

        type: {
            type: String,
            default: "expense"
        },

        expenseType: {
            type: String,
            enum: ["general", "salary"],
            required: true
        },

        category: {
            type: String,
            required: true,
            trim: true
        },

        expenseName: {
            type: String,
            default: "",
            trim: true
        },

        workerName: {
            type: String,
            default: "",
            trim: true
        },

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

        amount: {
            type: Number,
            required: true,
            min: 0
        },

        paymentMethod: {
            type: String,
            default: "Cash"
        },

        date: {
            type: Date,
            required: true,
            index: true
        },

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

module.exports = mongoose.model(
    "ExpenseInvoice",
    expenseInvoiceSchema
);