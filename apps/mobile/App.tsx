import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import BottomNav, { type MobileTab } from './src/components/BottomNav';
import CaptureScreen from './src/screens/CaptureScreen';
import QaScreen from './src/screens/QaScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import SummaryScreen from './src/screens/SummaryScreen';

const Tab = createBottomTabNavigator<Record<MobileTab, undefined>>();

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <NavigationContainer>
        <Tab.Navigator
          initialRouteName="capture"
          screenOptions={{ headerShown: false }}
          tabBar={(props) => (
            <BottomNav
              active={props.state.routes[props.state.index].name as MobileTab}
              onChange={(tab) => props.navigation.navigate(tab)}
            />
          )}
        >
          <Tab.Screen name="capture" component={CaptureScreen} />
          <Tab.Screen name="summary" component={SummaryScreen} />
          <Tab.Screen name="qa" component={QaScreen} />
          <Tab.Screen name="settings" component={SettingsScreen} />
        </Tab.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
