const mongoose=require('mongoose');
const validator=require('validator');
const userSchema=new mongoose.Schema({
    
        name:{
        type:String,
        required:true,
        maxlength:[40,'a user should have max length equal to 40'],  
        minlength:[6,'a user should have min length equal to 6']    
    },
        email:{
        type:String,
        unique:true,
        required:[true,'a user should have an email adress'],
         Validate:[validator.isEmail,'please provide a valid email']
        },
        phone: {
    type: String,
    trim: true,
    maxlength: [
        30,
        "Phone number cannot exceed 30 characters."
    ],
    default: ""
},
        role: {
    type: String,
    enum: ['admin', 'employee'],
    default: 'employee',
    required: true
},

permissions: {
    type: [String],
    enum: [
        'dashboard:read',

        'categories:read',
        'categories:create',
        'categories:update',
        'categories:delete',

        'products:read',
        'products:create',
        'products:update',
        'products:delete',

        'salesmen:read',
        'salesmen:create',
        'salesmen:update',
        'salesmen:delete',

        'suppliers:read',
        'suppliers:create',
        'suppliers:update',
        'suppliers:delete',

        'invoices:read',
        'invoices:create',
        'invoices:update',

        'expenses:read',
        'expenses:create',
        'expenses:update',
        'expenses:delete',

        'expenseProfiles:read',
        'expenseProfiles:create',
        'expenseProfiles:update',
        'expenseProfiles:delete',

        'expensePayments:read',
        'expensePayments:create',
        'expensePayments:update',
        'expensePayments:delete'
    ],
    default: []
},
         password:{
        type:String,
        required:[true,'a user must enter password'],
        // validator:passwordCheck
        minlength:[8,'please enter password equal to or greater than 8 characters'],
        select:false    
    },

       passwordChangedAt: {
  type: Date
}
})
const user=mongoose.model('user',userSchema);
module.exports=user;