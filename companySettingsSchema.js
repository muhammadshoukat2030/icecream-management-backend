// ============================================================
// FrostyOps - Company & Bill Settings Schema
// ============================================================

const mongoose = require("mongoose");

const companySettingsSchema = new mongoose.Schema({

    // Single-company application: one default settings document.
    key: {
        type: String,
        required: true,
        unique: true,
        default: "default",
        immutable: true
    },


    // ========================================================
    // COMPANY INFORMATION
    // ========================================================

    company: {

        companyName: {
            type: String,
            default: "AJWA ICE CREAM",
            trim: true
        },

        logoUrl: {
            type: String,
            default: ""
        },

        headOfficeLabel: {
            type: String,
            default: "Head Office",
            trim: true
        },

        addressLines: {
            type: [String],
            default: () => [
                "New Ring Road Near Madni Colony Back side Zantara Town Peshawar",
                "Peshawar Pakistan"
            ]
        },

        telephoneLabel: {
            type: String,
            default: "Tel #",
            trim: true
        },

        telephoneNumbers: {
            type: [String],
            default: () => [
                "091-2601784"
            ]
        },

        mobileLabel: {
            type: String,
            default: "Mobile #",
            trim: true
        },

        mobileNumbers: {
            type: [String],
            default: () => [
                "0345-9101300",
                "0317-1234570"
            ]
        },

        email: {
            type: String,
            default: "",
            trim: true,
            lowercase: true
        },

        website: {
            type: String,
            default: "",
            trim: true
        },

        city: {
            type: String,
            default: "Peshawar",
            trim: true
        },

        country: {
            type: String,
            default: "Pakistan",
            trim: true
        },

        currencySymbol: {
            type: String,
            default: "Rs.",
            trim: true
        }

    },


    // ========================================================
    // BILL AND STATEMENT CONFIGURATIONS
    //
    // Mixed allows us to store editable template settings
    // without requiring a database schema change whenever
    // we add a configurable print label or display option.
    //
    // Backend endpoints will validate allowed configuration
    // fields before saving user-submitted settings.
    // ========================================================

    billTemplates: {

        type: mongoose.Schema.Types.Mixed,

        default: function () {

            return {

                // ============================================
                // ISSUE STOCK - A4
                // ============================================

                issueInvoiceA4:
                    createInvoiceTemplate({

                        title: "INVOICE",

                        partyLabel: "Salesman",

                        partyIdLabel: "Salesman ID",

                        quantityLabel: "Sales",

                        netQuantityLabel: "Net S",

                        paperSize: "A4"

                    }),


                // ============================================
                // ISSUE STOCK - THERMAL
                // ============================================

                issueInvoiceThermal:
                    createInvoiceTemplate({

                        title: "SALES INVOICE",

                        partyLabel: "Salesman",

                        partyIdLabel: "Salesman ID",

                        quantityLabel: "Qty",

                        netQuantityLabel: "Net Sales",

                        paperSize: "thermal"

                    }),


                // ============================================
                // PURCHASE STOCK - A4
                // ============================================

                purchaseInvoiceA4:
                    createInvoiceTemplate({

                        title: "PURCHASE INVOICE",

                        partyLabel: "Supplier",

                        partyIdLabel: "Supplier ID",

                        quantityLabel: "Purchase",

                        netQuantityLabel: "Net",

                        paperSize: "A4"

                    }),


                // ============================================
                // PURCHASE STOCK - THERMAL
                // ============================================

                purchaseInvoiceThermal:
                    createInvoiceTemplate({

                        title: "PURCHASE INVOICE",

                        partyLabel: "Supplier",

                        partyIdLabel: "Supplier ID",

                        quantityLabel: "Qty",

                        netQuantityLabel: "Net Purchase",

                        paperSize: "thermal"

                    }),


                // ============================================
                // SALESMAN STATEMENT
                // ============================================

                salesmanStatement:
                    createStatementTemplate({

                        title: "SALESMAN STATEMENT / HISTORY",

                        partyLabel: "Salesman",

                        particulars: "Sales of Ice Cream"

                    }),


                // ============================================
                // SUPPLIER STATEMENT
                // ============================================

                supplierStatement:
                    createStatementTemplate({

                        title: "SUPPLIER STATEMENT / HISTORY",

                        partyLabel: "Supplier",

                        particulars: "Purchase of Ice Cream"

                    })

            };

        }

    }

}, {

    timestamps: true,

    minimize: false

});


// ============================================================
// INVOICE TEMPLATE DEFAULTS
// ============================================================

function createInvoiceTemplate(options) {

    const isThermal =
        options.paperSize === "thermal";


    return {

        enabled: true,

        title:
            options.title,

        header: {

            showLogo: true,

            showCompanyName: true,

            showAddress: true,

            showContacts: true

        },


        details: {

            fields: [

                {
                    key: "partyName",
                    label: options.partyLabel,
                    visible: true
                },

                {
                    key: "invoiceNo",
                    label: "Inv No.",
                    visible: true
                },

                {
                    key: "date",
                    label: "Date",
                    visible: true
                },

                {
                    key: "partyId",
                    label: options.partyIdLabel,
                    visible: true
                }

            ]

        },


        itemColumns: isThermal

            ? [

                {
                    key: "serial",
                    label: "#",
                    visible: true
                },

                {
                    key: "productName",
                    label: "Product",
                    visible: true
                },

                {
                    key: "quantity",
                    label: options.quantityLabel,
                    visible: true
                },

                {
                    key: "price",
                    label: "Price",
                    visible: true
                },

                {
                    key: "amount",
                    label: "Amount",
                    visible: true
                }

            ]

            : [

                {
                    key: "serial",
                    label: "No.",
                    visible: true
                },

                {
                    key: "productName",
                    label: "Type of Goods",
                    visible: true
                },

                {
                    key: "price",
                    label: "Price",
                    visible: true
                },

                {
                    key: "quantity",
                    label: options.quantityLabel,
                    visible: true
                },

                {
                    key: "returnQuantity",
                    label: "Return",
                    visible: true
                },

                {
                    key: "netQuantity",
                    label: options.netQuantityLabel,
                    visible: true
                },

                {
                    key: "amount",
                    label: "Amount",
                    visible: true
                }

            ],


        quantitySummary: {

            enabled: true,

            title: "SUBTOTAL:",

            rows: [

                {
                    key: "totalQuantity",
                    label: options.quantityLabel,
                    visible: true
                },

                {
                    key: "totalReturn",
                    label: "Return",
                    visible: true
                },

                {
                    key: "totalNet",
                    label: options.netQuantityLabel,
                    visible: true
                }

            ]

        },


        totals: [

            {
                key: "subtotal",
                label: "Sub Total",
                visible: true
            },

            {
                key: "commission",
                label: "Commission",
                visible: true,
                showRate: true
            },

            {
                key: "discount",
                label: "Discount",
                visible: true
            },

            {
                key: "netTotal",
                label: "Net Total",
                visible: true
            },

            {
                key: "cash",
                label: "Cash",
                visible: true
            },

            {
                key: "currentBill",
                label: "Current Bill",
                visible: true
            },

            {
                key: "arrears",
                label: "Arrears",
                visible: true
            },

            {
                key: "balance",
                label: "Balance",
                visible: true,
                emphasized: true
            }

        ],


        signatures: {

            enabled: true,

            entries: [

                {
                    title: "Prepared By",
                    description: "Accounts Clerk"
                },

                {
                    title: "Verified By",
                    description: "Manager Accounts"
                },

                {
                    title: "Approved By",
                    description: "MD/HoO"
                }

            ]

        },


        footer: {

            showThankYou:
                isThermal,

            thankYouText:
                "Thank You",

            showCompanyName:
                isThermal,

            message:
                isThermal
                    ? "Please keep this bill for your record."
                    : ""

        },


        page: {

            paperSize:
                options.paperSize,

            orientation:
                "portrait",

            marginMm:
                isThermal ? 0 : 15,

            thermalWidthMm:
                80

        }

    };

}


// ============================================================
// STATEMENT TEMPLATE DEFAULTS
// ============================================================

function createStatementTemplate(options) {

    return {

        enabled: true,

        title:
            options.title,

        header: {

            showLogo: true,

            showCompanyName: true,

            showAddress: true,

            showContacts: true

        },


        partyLabel:
            options.partyLabel,

        partyIdLabel:
            `${options.partyLabel} ID`,

        transactionCountLabel:
            "Total Transactions",

        openingBalanceLabel:
            "Opening Balance",


        particulars:
            options.particulars,


        showOpeningBalanceRow:
            true,


        columns: [

            {
                key: "serial",
                label: "S. No",
                visible: true
            },

            {
                key: "date",
                label: "Date",
                visible: true
            },

            {
                key: "invoiceNo",
                label: "Invoice No",
                visible: true
            },

            {
                key: "particulars",
                label: "Particulars",
                visible: true
            },

            {
                key: "quantity",
                label: "No's of Items",
                visible: true
            },

            {
                key: "amount",
                label: "Amount",
                visible: true
            },

            {
                key: "commission",
                label: "Commission/Discount",
                visible: true
            },

            {
                key: "cash",
                label: "Advance Payment",
                visible: true
            },

            {
                key: "balance",
                label: "Balance Amount",
                visible: true
            }

        ],


        signatures: {

            enabled: true,

            entries: [

                {
                    title: "Prepared By",
                    description: "Accounts Clerk"
                },

                {
                    title: "Verified By",
                    description: "Manager Accounts"
                },

                {
                    title: "Approved By",
                    description: "MD/HoO"
                }

            ]

        },


        footer: {

            message: "",

            showPageNumber: true

        },


        page: {

            paperSize: "A4",

            orientation: "landscape",

            marginMm: 12

        }

    };

}


// ============================================================
// MODEL
// ============================================================

const CompanySettings =
    mongoose.models.CompanySettings ||
    mongoose.model(
        "CompanySettings",
        companySettingsSchema
    );


module.exports = CompanySettings;