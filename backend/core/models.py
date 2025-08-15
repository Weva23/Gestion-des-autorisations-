from django.contrib.auth.models import AbstractUser
from django.db import models

class User(AbstractUser):
    ROLE_CHOICES = [
        ('demandeur', 'Demandeur'),
        ('secretaire_central', 'Secrétariat Central'),
        ('secretaire_general', 'Secrétariat Général'),
        ('dgi', 'DGI'),
        ('commission', 'Commission'),
        ('mmi', 'MMI'),
        ('admin', 'Administrateur'),
    ]
    role = models.CharField(max_length=32, choices=ROLE_CHOICES, default='demandeur')
