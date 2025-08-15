from rest_framework import serializers
from .models import User


class RegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True)

    class Meta:
        model = User
        fields = ['username', 'email', 'password', 'first_name', 'last_name', 'siren']

    def create(self, validated_data):
        user = User(
            username=validated_data['username'],
            email=validated_data['email'],
            first_name=validated_data.get('first_name', ''),
            last_name=validated_data.get('last_name', ''),
            siren=validated_data.get('siren', ''),
            role='demandeur',  # Forcer le rôle "demandeur"
            is_active=False  # Compte inactif tant que non confirmé par email
        )
        user.set_password(validated_data['password'])
        user.save()
        # Ici, tu peux déclencher l'envoi d'un email de confirmation
        return user
