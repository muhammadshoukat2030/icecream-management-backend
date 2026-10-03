const mongoose = require("mongoose");

const invoiceSchema = new mongoose.Schema({

    // =========================================================
    // Existing internal invoice ID
    // =========================================================
    id: {
        type: Number,
        required: true,
        unique: true
    },


    // =========================================================
    // Human-readable invoice number
    //
    // Salesman / Issue Stock:
    // 1, 2, 3, ...
    //
    // Supplier / Purchase Stock:
    // 1, 2, 3, ...
    //
    // Each type has its own sequence.
    //
    // Existing internal `id` remains separate.
    // =========================================================
    invoiceNo: {
        type: Number,
        min: 1
    },


    // "salesman" or "supplier"
    type: {
        type: String,
        enum: ["salesman", "supplier"],
        required: true
    },


    // ID coming from frontend
    partyId: {
        type: Number,
        required: true
    },


    // Name snapshot
    partyName: {
        type: String,
        required: true
    },


    date: {
        type: Date,
        default: Date.now
    },


    items: [
        {
            productId: {
                type: Number,
                required: true
            },

            productName: {
                type: String,
                required: true
            },

            quantity: {
                type: Number,
                required: true
            },

            price: {
                type: Number,
                required: true
            },

            returnQuantity: {
                type: Number,
                default: 0
            },

            amount: {
                type: Number,
                required: true
            },

            commissionApplicable: {
                type: String,
                default: "yes"
            }
        }
    ],


    subtotal: {
        type: Number,
        required: true
    },


    commission: {
        type: Number,
        default: 0
    },


    discount: {
        type: Number,
        default: 0
    },


    netTotal: {
        type: Number,
        required: true
    },


    cash: {
        type: Number,
        default: 0
    },


    balance: {
        type: Number,
        default: 0
    },


    arrears: {
        type: Number,
        default: 0
    },


    dynamicComission: {
        type: Number,
        default: 0.2
    }

});


// =========================================================
// UNIQUE HUMAN-READABLE INVOICE NUMBERS
//
// Salesman:
// type = salesman, invoiceNo = 1
//
// Supplier:
// type = supplier, invoiceNo = 1
//
// These are different because `type` is part of the index.
//
// Old invoices without invoiceNo remain allowed.
// =========================================================

invoiceSchema.index(
    {
        type: 1,
        invoiceNo: 1
    },
    {
        unique: true,

        partialFilterExpression: {
            invoiceNo: {
                $exists: true
            }
        }
    }
);


module.exports = mongoose.model(
    "Invoice",
    invoiceSchema
);